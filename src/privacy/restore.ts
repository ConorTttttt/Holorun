/**
 * Restore engine shared by both repositories.
 *
 * - Adds only what is missing; nothing already on this device is changed or overwritten.
 * - Safe to run again after an interruption: activities already here are recognised.
 * - Every restored activity is private. Publishing stays a separate, confirmed step.
 * - Privacy zones go first, so a route is never saved before the zones that protect it.
 * - A mute or block already set here wins over the one in the backup, and so do training settings.
 */
import { pickBodyStats, type BodyStats } from './bodyStats';
import { MAX_PLANNED_WORKOUTS } from '../domain/plannedWorkouts';
import type {
  ActionHashB64,
  ActivityEntry,
  AthleteProfileEntry,
  HiddenAthlete,
  HolochainRecord,
  PlannedWorkout,
  PrivacyZone,
  PrivateActivityData,
  TrainingSettings,
} from '../domain/types';
import type { UnfinishedBlock } from '../repositories/endRelationship';
import type { BackupActivity, ParsedBackup } from './backup';

type HiddenEntry = Omit<HiddenAthlete, 'hiddenAt'>;

export interface RestoreTarget {
  selfAgent: string;
  /** Throws unless the vault is writable and the identity is still the one restore began with. */
  assertReady(): Promise<void>;
  listOwnActivities(): Promise<Array<HolochainRecord<ActivityEntry>>>;
  listTelemetryHashes(): Promise<string[]>;
  putTelemetry(hash: ActionHashB64, data: PrivateActivityData): Promise<void>;
  /** Absent when hidden averages stay in the activity itself (Local Demo Mode). */
  putBodyStats?(hash: ActionHashB64, stats: BodyStats): Promise<void>;
  getTrainingSettings(): Promise<TrainingSettings>;
  saveTrainingSettings(settings: TrainingSettings): Promise<void>;
  listPlannedWorkouts(): Promise<PlannedWorkout[]>;
  addPlannedWorkouts(plans: PlannedWorkout[]): Promise<void>;
  listHiddenAthletes(): Promise<HiddenAthlete[]>;
  /** Mutes or blocks. A block also ends private access; returns what could not be ended. */
  hideAthlete(athlete: HiddenEntry): Promise<UnfinishedBlock | null>;
  createPrivateActivity(entry: ActivityEntry, data?: PrivateActivityData): Promise<void>;
  listPrivacyZones(): Promise<PrivacyZone[]>;
  savePrivacyZone(zone: PrivacyZone): Promise<void>;
  updateProfile(profile: AthleteProfileEntry): Promise<void>;
  /** True when the error concerns one item only, so the rest can continue. */
  isItemError(err: unknown): boolean;
}

export interface RestoreOptions {
  /** Replaces the current profile, units and goals. In Network Mode the profile is public. */
  restoreProfile?: boolean;
  onProgress?: (done: number, total: number) => void;
}

export interface RestorePreview {
  newActivities: number;
  /** Already here, but missing the raw track or hidden averages that the backup has. */
  detailsToPutBack: number;
  alreadyHere: number;
  newZones: number;
  newPlannedWorkouts: number;
  newHiddenAthletes: number;
  addsTrainingSettings: boolean;
}

export interface RestoreResult {
  activitiesAdded: number;
  detailsPutBack: number;
  alreadyHere: number;
  zonesAdded: number;
  plannedWorkoutsAdded: number;
  hiddenAthletesAdded: number;
  /** Blocked, but may still open what the user shares with followers. */
  stillFollowers: string[];
  /** Blocked, but the user may still follow them. */
  stillFollowing: string[];
  trainingSettingsRestored: boolean;
  profileRestored: boolean;
  failedTitles: string[];
}

interface RestorePlan {
  zones: PrivacyZone[];
  create: BackupActivity[];
  putBack: Array<{ hash: ActionHashB64; data?: PrivateActivityData; stats?: BodyStats }>;
  alreadyHere: number;
  plannedWorkouts: PlannedWorkout[];
  hidden: HiddenEntry[];
  training?: TrainingSettings;
}

/** A restored activity gets a new identity, so re-runs recognise it by its recorded facts. */
function fingerprint(e: ActivityEntry): string {
  return [Math.floor(e.startedAt), Math.round(e.elapsedTimeSec), Math.round(e.distanceMetres)].join('|');
}

async function plan(target: RestoreTarget, backup: ParsedBackup): Promise<RestorePlan> {
  const own = await target.listOwnActivities();
  const withTrack = new Set(await target.listTelemetryHashes());
  const zoneIds = new Set((await target.listPrivacyZones()).map((z) => z.id));

  const unmatched = new Map(own.map((r) => [String(r.meta.originalActionHash), r]));
  const matches = new Map<BackupActivity, HolochainRecord<ActivityEntry>>();
  for (const item of backup.activities) {
    const same = unmatched.get(item.originalActionHash);
    if (!same) continue;
    matches.set(item, same);
    unmatched.delete(item.originalActionHash);
  }
  // Each activity here accounts for at most one in the file, so genuine lookalikes all survive.
  const byFingerprint = new Map<string, Array<HolochainRecord<ActivityEntry>>>();
  for (const r of unmatched.values()) {
    const key = fingerprint(r.entry);
    byFingerprint.set(key, [...(byFingerprint.get(key) ?? []), r]);
  }

  const result: RestorePlan = { zones: [], create: [], putBack: [], alreadyHere: 0, plannedWorkouts: [], hidden: [] };
  const plansHere = new Set((await target.listPlannedWorkouts()).map((p) => p.id));
  result.plannedWorkouts = backup.plannedWorkouts
    .filter((p) => !plansHere.has(p.id))
    .slice(0, MAX_PLANNED_WORKOUTS - plansHere.size);
  const listed = new Set<string>([target.selfAgent, ...(await target.listHiddenAthletes()).map((a) => a.agent)]);
  for (const athlete of backup.hiddenAthletes) {
    if (listed.has(athlete.agent)) continue;
    listed.add(athlete.agent);
    result.hidden.push(athlete);
  }
  if (backup.trainingSettings && Object.keys(await target.getTrainingSettings()).length === 0) {
    result.training = backup.trainingSettings;
  }
  for (const zone of backup.privacyZones) {
    if (zoneIds.has(zone.id)) continue;
    zoneIds.add(zone.id);
    result.zones.push(zone);
  }
  for (const item of backup.activities) {
    const match = matches.get(item) ?? byFingerprint.get(fingerprint(item.entry))?.shift();
    if (!match) {
      result.create.push(item);
      continue;
    }
    result.alreadyHere += 1;
    const hash = match.meta.originalActionHash;
    const data = withTrack.has(hash) ? undefined : item.privateData;
    const statsMissing =
      target.putBodyStats !== undefined && match.entry.hideBiometrics === true && !pickBodyStats(match.entry);
    const stats = (statsMissing && pickBodyStats(item.entry)) || undefined;
    if (data || stats) result.putBack.push({ hash, data, stats });
  }
  // Oldest first, so an interrupted restore leaves a gap at the recent end only.
  result.create.sort((a, b) => a.entry.startedAt - b.entry.startedAt);
  return result;
}

export async function previewRestore(target: RestoreTarget, backup: ParsedBackup): Promise<RestorePreview> {
  await target.assertReady();
  const p = await plan(target, backup);
  return {
    newActivities: p.create.length,
    detailsToPutBack: p.putBack.length,
    alreadyHere: p.alreadyHere,
    newZones: p.zones.length,
    newPlannedWorkouts: p.plannedWorkouts.length,
    newHiddenAthletes: p.hidden.length,
    addsTrainingSettings: p.training !== undefined,
  };
}

export async function runRestore(
  target: RestoreTarget,
  backup: ParsedBackup,
  options: RestoreOptions = {},
): Promise<RestoreResult> {
  await target.assertReady();
  const p = await plan(target, backup);
  const result: RestoreResult = {
    activitiesAdded: 0,
    detailsPutBack: 0,
    alreadyHere: p.alreadyHere,
    zonesAdded: 0,
    plannedWorkoutsAdded: 0,
    hiddenAthletesAdded: 0,
    stillFollowers: [],
    stillFollowing: [],
    trainingSettingsRestored: false,
    profileRestored: false,
    failedTitles: [],
  };
  const total = p.create.length + p.putBack.length;
  let done = 0;
  options.onProgress?.(done, total);

  for (const zone of p.zones) {
    await target.assertReady();
    await target.savePrivacyZone(zone);
    result.zonesAdded += 1;
  }
  for (const athlete of p.hidden) {
    await target.assertReady();
    const unfinished = await target.hideAthlete(athlete);
    result.hiddenAthletesAdded += 1;
    const name = athlete.displayName ?? athlete.agent;
    if (unfinished?.stillFollower) result.stillFollowers.push(name);
    if (unfinished?.stillFollowing) result.stillFollowing.push(name);
  }
  if (p.plannedWorkouts.length > 0) {
    await target.assertReady();
    await target.addPlannedWorkouts(p.plannedWorkouts);
    result.plannedWorkoutsAdded = p.plannedWorkouts.length;
  }
  if (p.training) {
    await target.assertReady();
    await target.saveTrainingSettings(p.training);
    result.trainingSettingsRestored = true;
  }
  for (const { hash, data, stats } of p.putBack) {
    await target.assertReady();
    if (data) await target.putTelemetry(hash, data);
    if (stats) await target.putBodyStats?.(hash, stats);
    result.detailsPutBack += 1;
    options.onProgress?.((done += 1), total);
  }
  for (const item of p.create) {
    await target.assertReady();
    try {
      await target.createPrivateActivity(item.entry, item.privateData);
      result.activitiesAdded += 1;
    } catch (err) {
      if (!target.isItemError(err)) throw err;
      result.failedTitles.push(item.entry.title);
    }
    options.onProgress?.((done += 1), total);
  }
  if (options.restoreProfile && backup.profile) {
    await target.assertReady();
    await target.updateProfile(backup.profile);
    result.profileRestored = true;
  }
  return result;
}
