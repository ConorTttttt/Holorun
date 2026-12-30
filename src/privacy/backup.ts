/**
 * Backup reader: turns the JSON written by "Export Complete Vault" back into typed data.
 *
 * The file is untrusted input (it may be damaged, hand-edited or crafted), so only known,
 * range-checked fields are copied out and nothing is written here. Errors are fixed text and
 * never quote the file. A damaged privacy zone rejects the whole file: restoring routes while
 * silently dropping the zone that protects them could expose a home address later.
 */
import { NETWORK_EXPORT_SCHEMA, validateZone } from './NetworkVault';
import { buildPublicationPayload } from './publication';
import { MAX_PLANNED_WORKOUTS, validatePlannedWorkout } from '../domain/plannedWorkouts';
import { validateTrainingSettings } from '../domain/training';
import { isEncryptedPayload } from '../domain/vaultCrypto';
import {
  ALL_ACTIVITY_TYPES,
  type ActivityEntry,
  type ActivityType,
  type AgentPubKeyB64,
  type AthleteProfileEntry,
  type GPSPoint,
  type HiddenAthlete,
  type PlannedWorkout,
  type PrivacyZone,
  type PrivateActivityData,
  type TrainingSettings,
} from '../domain/types';

export const LOCAL_EXPORT_SCHEMA = 'trailmesh.local-export.v0.2';
/** Browsers cannot hold a longer file as one string. */
export const MAX_BACKUP_BYTES = 500 * 1024 * 1024;
const MAX_ACTIVITIES = 50_000;
const MAX_ZONES = 1_000;
const MAX_HIDDEN = 10_000;
const MAX_TRACK_POINTS = 1_000_000;

export type BackupMode = 'holochain_network' | 'local_demo';

export interface BackupActivity {
  /** Identity on the device that made the backup. Only compared, never written. */
  originalActionHash: string;
  /** Always `private`: restoring must never publish. */
  entry: ActivityEntry;
  privateData?: PrivateActivityData;
  /** The raw track existed but the vault was locked when the backup was made. */
  telemetryLocked: boolean;
  wasPublic: boolean;
}

export interface ParsedBackup {
  mode: BackupMode;
  exportedAt?: number;
  /** Agent key that made the backup (Network Mode only). */
  sourceAgent?: string;
  activities: BackupActivity[];
  /** Activities in the file that could not be read. */
  unreadableCount: number;
  /** Generated Local Demo samples, which are never restored. */
  sampleCount: number;
  privacyZones: PrivacyZone[];
  zonesLocked: boolean;
  profile?: AthleteProfileEntry;
  trainingSettings?: TrainingSettings;
  plannedWorkouts: PlannedWorkout[];
  /** Muted and blocked athletes. */
  hiddenAthletes: Array<Omit<HiddenAthlete, 'hiddenAt'>>;
  /** Training settings, planned workouts or muted/blocked entries in the file could not be read. */
  settingsDamaged: boolean;
}

export type BackupErrorReason =
  | 'too_large'
  | 'not_a_backup'
  | 'wrong_mode'
  | 'damaged_zones'
  | 'too_many_items'
  | 'wrong_password'
  | 'password_too_short';

const MESSAGES: Record<BackupErrorReason, string> = {
  too_large: 'This file is too large to restore in the browser (500 MB limit).',
  not_a_backup: 'This file is not a TrailMesh backup, or it is damaged.',
  wrong_mode:
    'This backup was made in the other mode. Local Demo and Network backups are kept separate, so switch mode and try again.',
  damaged_zones:
    'A privacy zone in this backup is damaged. Nothing was restored, because your routes could lose their protection.',
  wrong_password: 'That password does not open this backup. If you are sure it is right, the file may be damaged.',
  password_too_short: 'Choose a longer backup password.',
  too_many_items: 'This backup holds more items than TrailMesh can restore.',
};

/** Fixed, author-written messages only: safe to show. */
export class BackupError extends Error {
  readonly reason: BackupErrorReason;
  constructor(reason: BackupErrorReason) {
    super(MESSAGES[reason]);
    this.name = 'BackupError';
    this.reason = reason;
  }
}

type Json = Record<string, unknown>;

function asObject(v: unknown): Json | null {
  return typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Json) : null;
}

function str(v: unknown, max: number): string | undefined {
  return typeof v === 'string' && v.length > 0 ? v.slice(0, max) : undefined;
}

function num(v: unknown, min = 0, max = Number.MAX_SAFE_INTEGER): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max ? v : undefined;
}

function isLngLat(p: unknown): p is [number, number] {
  return (
    Array.isArray(p) && p.length === 2 && num(p[0], -180, 180) !== undefined && num(p[1], -90, 90) !== undefined
  );
}

/** Undefined when absent; throws when present but malformed. */
function readLine(v: unknown): Array<[number, number]> | undefined {
  if (v === undefined || v === null) return undefined;
  if (!Array.isArray(v) || !v.every(isLngLat)) throw new BackupError('not_a_backup');
  return v.map((p) => [p[0], p[1]]);
}

function readEntry(raw: Json): ActivityEntry {
  const segments = raw.publicRouteSegments;
  if (segments !== undefined && segments !== null && !Array.isArray(segments)) throw new BackupError('not_a_backup');
  const entry = {
    title: raw.title,
    description: raw.description ?? '',
    activityType: raw.activityType,
    startedAt: raw.startedAt,
    distanceMetres: raw.distanceMetres,
    movingTimeSec: raw.movingTimeSec,
    elapsedTimeSec: raw.elapsedTimeSec,
    elevationGainMetres: raw.elevationGainMetres,
    avgSpeedMps: raw.avgSpeedMps,
    maxSpeedMps: raw.maxSpeedMps,
    avgHeartRateBpm: raw.avgHeartRateBpm ?? undefined,
    avgPowerWatts: raw.avgPowerWatts ?? undefined,
    avgCadenceRpm: raw.avgCadenceRpm ?? undefined,
    visibility: 'private',
    publicRoutePoints: readLine(raw.publicRoutePoints),
    publicRouteSegments: (segments as unknown[] | null | undefined)?.map((s) => readLine(s) ?? []),
    elevationProfile: Array.isArray(raw.elevationProfile)
      ? raw.elevationProfile.filter((v) => typeof v === 'number' && Number.isFinite(v))
      : [],
    syncState: 'local_private',
    sourceDevice: str(raw.sourceDevice, 200),
    editedTotals: raw.editedTotals === true,
    hideBiometrics: raw.hideBiometrics === true,
    hideMap: raw.hideMap === true,
  } as ActivityEntry;
  // Same type and range checks as every other save; throws when a field is invalid.
  buildPublicationPayload(entry, { zones: [] });
  return entry;
}

function readTelemetry(v: unknown): PrivateActivityData {
  const raw = asObject(v);
  if (!raw || !Array.isArray(raw.rawGpsTrack) || raw.rawGpsTrack.length > MAX_TRACK_POINTS) {
    throw new BackupError('not_a_backup');
  }
  const rawGpsTrack = raw.rawGpsTrack.map((p: unknown): GPSPoint => {
    const o = asObject(p);
    const lat = num(o?.lat, -90, 90);
    const lng = num(o?.lng, -180, 180);
    const time = num(o?.time, -Number.MAX_SAFE_INTEGER);
    if (!o || lat === undefined || lng === undefined || time === undefined) throw new BackupError('not_a_backup');
    const point: GPSPoint = { lat, lng, time };
    const ele = num(o.ele, -100_000, 100_000);
    const hr = num(o.hr);
    const power = num(o.power);
    const cadence = num(o.cadence);
    if (ele !== undefined) point.ele = ele;
    if (hr !== undefined) point.hr = hr;
    if (power !== undefined) point.power = power;
    if (cadence !== undefined) point.cadence = cadence;
    return point;
  });
  return {
    rawGpsTrack,
    originalFileName: str(raw.originalFileName, 500),
    originalFileFormat: str(raw.originalFileFormat, 50),
    privacyZoneApplied: raw.privacyZoneApplied === true,
    maskedPointCount: num(raw.maskedPointCount),
  };
}

function readProfile(v: unknown): AthleteProfileEntry | undefined {
  const raw = asObject(asObject(v)?.entry);
  const displayName = str(raw?.displayName, 500)?.trim();
  if (!raw || !displayName) return undefined;
  const goals = asObject(raw.weeklyGoalsBySport);
  return {
    displayName,
    bio: str(raw.bio, 10_000) ?? '',
    location: str(raw.location, 500),
    avatarUrl: str(raw.avatarUrl, 2_000),
    favouriteSports: Array.isArray(raw.favouriteSports)
      ? ALL_ACTIVITY_TYPES.filter((t: ActivityType) => (raw.favouriteSports as unknown[]).includes(t))
      : [],
    unitPreference: raw.unitPreference === 'imperial' ? 'imperial' : 'metric',
    weeklyDistanceGoalKm: num(raw.weeklyDistanceGoalKm) ?? 0,
    weeklyGoalsBySport: goals
      ? {
          runningKm: num(goals.runningKm) ?? 0,
          cyclingKm: num(goals.cyclingKm) ?? 0,
          hikingWalkingKm: num(goals.hikingWalkingKm) ?? 0,
        }
      : undefined,
  };
}

function readZones(v: unknown): { zones: PrivacyZone[]; locked: boolean } {
  if (Array.isArray(v)) {
    if (v.length > MAX_ZONES) throw new BackupError('too_many_items');
    try {
      return { zones: v.map((z) => validateZone(z as PrivacyZone)), locked: false };
    } catch {
      throw new BackupError('damaged_zones');
    }
  }
  const status = asObject(v)?.status;
  if (status === 'locked' || status === 'excluded') return { zones: [], locked: status === 'locked' };
  throw new BackupError('damaged_zones');
}

function readTrainingSettings(v: unknown): { settings?: TrainingSettings; damaged: boolean } {
  const raw = asObject(v);
  if (!raw || raw.status !== undefined) return { damaged: false };
  try {
    const settings = validateTrainingSettings(raw as TrainingSettings);
    return { settings: Object.keys(settings).length > 0 ? settings : undefined, damaged: false };
  } catch {
    return { damaged: true };
  }
}

function readPlannedWorkouts(v: unknown): { list: PlannedWorkout[]; damaged: boolean } {
  // Absent in older backups; a status object when the vault was locked.
  if (v === undefined || asObject(v)?.status !== undefined) return { list: [], damaged: false };
  if (!Array.isArray(v) || v.length > MAX_PLANNED_WORKOUTS) return { list: [], damaged: true };
  const list: PlannedWorkout[] = [];
  for (const item of v as unknown[]) {
    try {
      list.push(validatePlannedWorkout(item as PlannedWorkout));
    } catch {
      // Counted as damaged below.
    }
  }
  return { list, damaged: list.length < v.length };
}

const NETWORK_AGENT = /^uhCAk[A-Za-z0-9_-]{48}$/;

function readHiddenAthletes(v: unknown, mode: BackupMode): { list: ParsedBackup['hiddenAthletes']; damaged: boolean } {
  if (v === undefined) return { list: [], damaged: false };
  if (!Array.isArray(v) || v.length > MAX_HIDDEN) return { list: [], damaged: true };
  const list: ParsedBackup['hiddenAthletes'] = [];
  for (const item of v as unknown[]) {
    const raw = asObject(item);
    const agent = str(raw?.agent, 200);
    if (!raw || !agent || (mode === 'holochain_network' && !NETWORK_AGENT.test(agent))) continue;
    if (raw.level !== 'muted' && raw.level !== 'blocked') continue;
    list.push({ agent: agent as AgentPubKeyB64, level: raw.level, displayName: str(raw.displayName, 120) });
  }
  return { list, damaged: list.length < v.length };
}

/** Parses a backup for `mode`. Throws `BackupError`; writes nothing. */
export function parseBackup(json: string, mode: BackupMode): ParsedBackup {
  let root: Json | null;
  try {
    root = asObject(JSON.parse(json));
  } catch {
    throw new BackupError('not_a_backup');
  }
  if (!root || (root.schema !== NETWORK_EXPORT_SCHEMA && root.schema !== LOCAL_EXPORT_SCHEMA)) {
    throw new BackupError('not_a_backup');
  }
  const fileMode: BackupMode = root.schema === NETWORK_EXPORT_SCHEMA ? 'holochain_network' : 'local_demo';
  if (fileMode !== mode) throw new BackupError('wrong_mode');
  if (!Array.isArray(root.activities)) throw new BackupError('not_a_backup');
  if (root.activities.length > MAX_ACTIVITIES) throw new BackupError('too_many_items');

  const { zones, locked } = readZones(root.privacyZones);
  const activities: BackupActivity[] = [];
  let unreadableCount = 0;
  let sampleCount = 0;
  for (const item of root.activities as unknown[]) {
    try {
      const row = asObject(item);
      if (row?.isDemoData === true) {
        sampleCount += 1;
        continue;
      }
      const record = asObject(row?.record);
      const rawEntry = asObject(record?.entry);
      const originalActionHash = str(asObject(record?.meta)?.originalActionHash, 200);
      if (!row || !rawEntry || !originalActionHash) throw new BackupError('not_a_backup');
      const telemetry = asObject(row.telemetry);
      const rawPrivate = fileMode === 'holochain_network' ? telemetry?.data : row.privateData;
      // Ciphertext is unusable: the export deliberately leaves out the salt.
      const telemetryLocked = telemetry?.status === 'locked' || isEncryptedPayload(rawPrivate);
      const hasTelemetry = !telemetryLocked && rawPrivate !== undefined && rawPrivate !== null;
      activities.push({
        originalActionHash,
        entry: readEntry(rawEntry),
        privateData: hasTelemetry ? readTelemetry(rawPrivate) : undefined,
        telemetryLocked,
        wasPublic: rawEntry.visibility === 'public',
      });
    } catch {
      unreadableCount += 1;
    }
  }

  const exportedAt = typeof root.exportedAt === 'string' ? Date.parse(root.exportedAt) : Number.NaN;
  const training = readTrainingSettings(root.trainingSettings);
  const planned = readPlannedWorkouts(root.plannedWorkouts);
  const hidden = readHiddenAthletes(root.hiddenAthletes, fileMode);
  return {
    mode: fileMode,
    exportedAt: Number.isFinite(exportedAt) ? exportedAt : undefined,
    sourceAgent: str(asObject(root.scope)?.agentPubKey, 200),
    activities,
    unreadableCount,
    sampleCount,
    privacyZones: zones,
    zonesLocked: locked,
    profile: readProfile(root.profile),
    trainingSettings: training.settings,
    plannedWorkouts: planned.list,
    hiddenAthletes: hidden.list,
    settingsDamaged: training.damaged || planned.damaged || hidden.damaged,
  };
}
