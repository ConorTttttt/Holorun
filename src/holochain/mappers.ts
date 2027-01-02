/**
 * Pure conversions between the TrailMesh wire contract (`contract.ts`, snake_case, raw hashes,
 * µs timestamps) and the UI domain model (`src/domain/types.ts`, camelCase, branded base64
 * hashes, ms timestamps). No I/O, no global state: safe to unit-test in isolation.
 */
import { decodeHashFromBase64, encodeHashToBase64, HASH_TYPE_PREFIX } from '@holochain/client';
import type {
  ActionHashB64,
  ActivityEntry,
  ActivityType,
  ActivityVisibility,
  AgentPubKeyB64,
  AthleteProfileEntry,
  ClubEntry,
  ClubInput,
  CommentRecord,
  EntryHashB64,
  HolochainRecord,
  KudosLink,
  RecordMeta,
  RepositoryEventType,
  SharingStatus,
  UnitPreference,
} from '../domain/types';
import type {
  WireActivityRecord,
  WireActivitySummary,
  WireActivityType,
  WireActivityVisibility,
  WireAthleteProfile,
  WireClub,
  WireClubRecord,
  WireCommentRecord,
  WireHash,
  WireKudosInfo,
  WireLocalChangeSignal,
  WireProfilePreferences,
  WireProfileRecord,
  WireRecordMeta,
  WireTimestamp,
} from './contract';
import { LIMITS } from './contract';
import type { SanitisedSummary } from '../privacy/publication';
import { TrailMeshNetworkError } from './errors';

// ------------------------------------------------------------- timestamps ---

/** Accepts number or bigint (msgpack int64) microseconds; returns integer ms. */
export function microsToMillis(us: WireTimestamp | bigint): number {
  const n = typeof us === 'bigint' ? Number(us) : us;
  return Math.floor(n / 1000);
}

export function millisToMicros(ms: number): WireTimestamp {
  return Math.trunc(ms) * 1000;
}

// ------------------------------------------------------------------ hashes ---

export type HashKind = 'action' | 'entry' | 'agent' | 'dna';

const HOLO_HASH_LENGTH = 39;

function prefixMatches(hash: Uint8Array, kind: HashKind): boolean {
  const prefix = HASH_TYPE_PREFIX[kind];
  return prefix.every((byte, i) => hash[i] === byte);
}

/** Validating encoder: rejects anything that is not a 39-byte HoloHash of the given kind. */
export function encodeHash(hash: WireHash, kind: HashKind): string {
  if (!(hash instanceof Uint8Array) || hash.length !== HOLO_HASH_LENGTH || !prefixMatches(hash, kind)) {
    throw new TrailMeshNetworkError('INCOMPATIBLE_APP', 'The local runtime returned malformed data.');
  }
  return encodeHashToBase64(hash);
}

/** Validating decoder for user/route-supplied base64 hashes (`u`-prefixed). */
export function decodeHash(b64: string, kind: HashKind): WireHash {
  if (typeof b64 !== 'string' || !b64.startsWith('u')) {
    throw new TrailMeshNetworkError('INVALID_INPUT', 'Invalid record identifier.');
  }
  let raw: Uint8Array;
  try {
    raw = decodeHashFromBase64(b64);
  } catch {
    throw new TrailMeshNetworkError('INVALID_INPUT', 'Invalid record identifier.');
  }
  if (raw.length !== HOLO_HASH_LENGTH || !prefixMatches(raw, kind)) {
    throw new TrailMeshNetworkError('INVALID_INPUT', 'Invalid record identifier.');
  }
  return raw;
}

export function isValidHashB64(b64: string, kind: HashKind): boolean {
  try {
    decodeHash(b64, kind);
    return true;
  } catch {
    return false;
  }
}

export const toActionHashB64 = (h: WireHash): ActionHashB64 => encodeHash(h, 'action') as ActionHashB64;
export const toEntryHashB64 = (h: WireHash): EntryHashB64 => encodeHash(h, 'entry') as EntryHashB64;
export const toAgentPubKeyB64 = (h: WireHash): AgentPubKeyB64 => encodeHash(h, 'agent') as AgentPubKeyB64;
export const fromActionHashB64 = (b64: ActionHashB64 | string): WireHash => decodeHash(b64, 'action');
export const fromAgentPubKeyB64 = (b64: AgentPubKeyB64 | string): WireHash => decodeHash(b64, 'agent');

// -------------------------------------------------------------------- meta ---

export function mapRecordMeta(meta: WireRecordMeta): RecordMeta {
  const mapped: RecordMeta = {
    originalActionHash: toActionHashB64(meta.original_action_hash),
    actionHash: toActionHashB64(meta.action_hash),
    entryHash: toEntryHashB64(meta.entry_hash),
    author: toAgentPubKeyB64(meta.author),
    createdAt: microsToMillis(meta.created_at),
  };
  if (meta.updated_at !== null && meta.updated_at !== undefined) {
    mapped.updatedAt = microsToMillis(meta.updated_at);
  }
  return mapped;
}

// -------------------------------------------------------------- activities ---

const optionalNumber = (v: number | null | undefined): number | undefined =>
  typeof v === 'number' && Number.isFinite(v) ? v : undefined;

/** Flattens segments for renderers that only understand a single polyline. */
export function flattenRouteSegments(
  segments: Array<Array<[number, number]>> | undefined,
): Array<[number, number]> | undefined {
  if (!segments || segments.length === 0) return undefined;
  const flat: Array<[number, number]> = [];
  for (const seg of segments) for (const p of seg) flat.push([p[0], p[1]]);
  return flat.length >= 2 ? flat : undefined;
}

export function mapActivitySummaryToEntry(
  summary: WireActivitySummary,
  visibility: WireActivityVisibility,
  sharingStatus: SharingStatus,
  clubHash: WireHash | null,
): ActivityEntry {
  const segments = summary.route?.segments
    ?.filter((seg) => Array.isArray(seg) && seg.length >= 2)
    .map((seg) => seg.map((p) => [p[0], p[1]] as [number, number]));
  const entry: ActivityEntry = {
    title: summary.title,
    description: summary.description,
    activityType: summary.activity_type as ActivityType,
    startedAt: microsToMillis(summary.started_at),
    distanceMetres: summary.distance_metres,
    movingTimeSec: summary.moving_time_sec,
    elapsedTimeSec: summary.elapsed_time_sec,
    elevationGainMetres: summary.elevation_gain_metres,
    avgSpeedMps: summary.avg_speed_mps,
    maxSpeedMps: summary.max_speed_mps,
    avgHeartRateBpm: optionalNumber(summary.avg_heart_rate_bpm),
    avgPowerWatts: optionalNumber(summary.avg_power_watts),
    avgCadenceRpm: optionalNumber(summary.avg_cadence_rpm),
    visibility: visibility as ActivityVisibility,
    elevationProfile: Array.isArray(summary.elevation_profile) ? [...summary.elevation_profile] : [],
    syncState: sharingStatus === 'published' ? 'published_dht' : 'local_private',
    sourceDevice: summary.source_device ?? undefined,
    editedTotals: summary.edited_totals,
    hideBiometrics: summary.hide_biometrics,
    hideMap: summary.hide_map,
    sharingStatus,
  };
  if (segments && segments.length > 0) {
    entry.publicRouteSegments = segments;
    entry.publicRoutePoints = flattenRouteSegments(segments);
  }
  if (clubHash) entry.clubId = toActionHashB64(clubHash);
  return entry;
}

export function mapActivityRecord(record: WireActivityRecord): HolochainRecord<ActivityEntry> {
  return {
    meta: mapRecordMeta(record.meta),
    entry: mapActivitySummaryToEntry(
      record.summary,
      record.visibility,
      record.sharing_status as SharingStatus,
      record.club_hash,
    ),
  };
}

function roundFinite(v: number | undefined, fallback = 0): number {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : fallback;
}

/**
 * Normalises route segments to the contract bounds (≤16 segments, ≥2 points each,
 * ≤512 points total). Never bridges segments.
 */
export function boundRouteSegments(
  segments: Array<Array<[number, number]>> | undefined,
): Array<Array<[number, number]>> | null {
  if (!segments) return null;
  const out: Array<Array<[number, number]>> = [];
  let total = 0;
  for (const seg of segments) {
    if (out.length >= LIMITS.routeMaxSegments) break;
    const clean = seg.filter(
      (p) =>
        Array.isArray(p) &&
        Number.isFinite(p[0]) &&
        Number.isFinite(p[1]) &&
        Math.abs(p[0]) <= 180 &&
        Math.abs(p[1]) <= 90,
    );
    if (clean.length < 2) continue;
    const room = LIMITS.routeMaxPointsTotal - total;
    if (room < 2) break;
    const kept = clean.length <= room ? clean : clean.slice(0, room);
    out.push(kept.map((p) => [p[0], p[1]] as [number, number]));
    total += kept.length;
  }
  return out.length > 0 ? out : null;
}

/**
 * Re-shapes Agent 4's `SanitisedSummary` (camelCase, ms) into the wire `ActivitySummary`
 * (snake_case, µs). Privacy filtering happens ONLY in `buildPublicationPayload`; this function
 * adds nothing and drops nothing except re-bounding the route defensively.
 */
export function sanitisedSummaryToWire(s: SanitisedSummary): WireActivitySummary {
  const segments = s.hideMap ? null : boundRouteSegments(s.route?.segments);
  return {
    title: s.title,
    description: s.description,
    activity_type: s.activityType as WireActivityType,
    started_at: millisToMicros(s.startedAt),
    distance_metres: s.distanceMetres,
    moving_time_sec: s.movingTimeSec,
    elapsed_time_sec: s.elapsedTimeSec,
    elevation_gain_metres: s.elevationGainMetres,
    avg_speed_mps: s.avgSpeedMps,
    max_speed_mps: s.maxSpeedMps,
    avg_heart_rate_bpm: s.hideBiometrics ? null : s.avgHeartRateBpm,
    avg_power_watts: s.hideBiometrics ? null : s.avgPowerWatts,
    avg_cadence_rpm: s.hideBiometrics ? null : s.avgCadenceRpm,
    route: segments ? { segments } : null,
    elevation_profile: [...s.elevationProfile],
    source_device: s.sourceDevice,
    edited_totals: s.editedTotals,
    hide_biometrics: s.hideBiometrics,
    hide_map: s.hideMap,
  };
}

export function toWireVisibility(v: ActivityVisibility): WireActivityVisibility {
  return v;
}

/**
 * What the trailmesh network does with a requested visibility (API contract §6). The repository
 * upgrades 'followers' to `shared_followers` once an encrypted copy really exists.
 */
export function expectedSharingStatus(v: ActivityVisibility): SharingStatus {
  if (v === 'public') return 'published';
  if (v === 'private') return 'private';
  return 'restricted_unavailable';
}

/** Public ↔ non-public is a visibility-class change (record replaced, new identity). */
export function isVisibilityClassChange(from: ActivityVisibility, to: ActivityVisibility): boolean {
  return (from === 'public') !== (to === 'public');
}

// ---------------------------------------------------------------- profiles ---

export const DEFAULT_UNIT_PREFERENCE: UnitPreference = 'metric';
export const DEFAULT_WEEKLY_GOAL_KM = 0;

export function mapProfileFields(
  profile: WireAthleteProfile,
): Pick<AthleteProfileEntry, 'displayName' | 'bio' | 'location' | 'avatarUrl' | 'favouriteSports'> {
  return {
    displayName: profile.display_name,
    bio: profile.bio,
    location: profile.location ?? undefined,
    avatarUrl: profile.avatar_url ?? undefined,
    favouriteSports: (profile.favourite_sports ?? []) as ActivityType[],
  };
}

/** All a private athlete publishes: the name, so that others can find and ask to follow them. */
export function nameOnlyProfile(profile: WireAthleteProfile): WireAthleteProfile {
  return { display_name: profile.display_name, bio: '', location: null, avatar_url: null, favourite_sports: [] };
}

export function mapProfileRecord(record: WireProfileRecord): HolochainRecord<AthleteProfileEntry> {
  const prefs = record.preferences;
  const entry: AthleteProfileEntry = {
    ...mapProfileFields(record.profile),
    unitPreference: (prefs?.unit_preference as UnitPreference | undefined) ?? DEFAULT_UNIT_PREFERENCE,
    weeklyDistanceGoalKm: prefs?.weekly_distance_goal_km ?? DEFAULT_WEEKLY_GOAL_KM,
  };
  if (prefs?.weekly_goals_by_sport) {
    entry.weeklyGoalsBySport = {
      runningKm: prefs.weekly_goals_by_sport.running_km,
      cyclingKm: prefs.weekly_goals_by_sport.cycling_km,
      hikingWalkingKm: prefs.weekly_goals_by_sport.hiking_walking_km,
    };
  }
  return { meta: mapRecordMeta(record.meta), entry };
}

export function profileEntryToWire(entry: AthleteProfileEntry): {
  profile: WireAthleteProfile;
  preferences: WireProfilePreferences;
} {
  const trimOrNull = (s: string | undefined) => (s && s.trim() ? s.trim() : null);
  return {
    profile: {
      display_name: entry.displayName.trim(),
      bio: entry.bio ?? '',
      location: trimOrNull(entry.location),
      avatar_url: trimOrNull(entry.avatarUrl),
      favourite_sports: Array.from(new Set(entry.favouriteSports)) as WireActivityType[],
    },
    preferences: {
      unit_preference: entry.unitPreference,
      weekly_distance_goal_km: roundFinite(entry.weeklyDistanceGoalKm),
      weekly_goals_by_sport: entry.weeklyGoalsBySport
        ? {
            running_km: roundFinite(entry.weeklyGoalsBySport.runningKm),
            cycling_km: roundFinite(entry.weeklyGoalsBySport.cyclingKm),
            hiking_walking_km: roundFinite(entry.weeklyGoalsBySport.hikingWalkingKm),
          }
        : null,
    },
  };
}

// ------------------------------------------------------------------ social ---

export function mapKudos(activityHash: ActionHashB64, kudos: WireKudosInfo[]): KudosLink[] {
  return kudos.map((k) => ({
    actionHash: toActionHashB64(k.link_action_hash),
    activityHash,
    author: toAgentPubKeyB64(k.giver),
    createdAt: microsToMillis(k.created_at),
  }));
}

export function mapCommentRecord(record: WireCommentRecord): CommentRecord {
  return {
    meta: mapRecordMeta(record.meta),
    entry: {
      activityHash: toActionHashB64(record.activity_hash),
      body: record.body,
    },
  };
}

// ------------------------------------------------------------------- clubs ---

export function mapClubRecord(record: WireClubRecord): HolochainRecord<ClubEntry> {
  return {
    meta: mapRecordMeta(record.meta),
    entry: {
      name: record.club.name,
      description: record.club.description,
      location: record.club.location,
      sport: record.club.sport as ActivityType,
      memberCount: record.member_count,
      isMember: record.is_member,
    },
  };
}

export function clubInputToWire(input: ClubInput): WireClub {
  return {
    name: input.name.trim(),
    description: input.description.trim(),
    location: input.location.trim(),
    sport: input.sport as WireActivityType,
  };
}

// ----------------------------------------------------------------- signals ---

export function isLocalChangeSignal(payload: unknown): payload is WireLocalChangeSignal {
  if (!payload || typeof payload !== 'object') return false;
  const p = payload as Record<string, unknown>;
  return p.type === 'local_change' && typeof p.zome === 'string' && typeof p.kind === 'string';
}

/** Maps a coordinator zome name to the repository event the UI refreshes on. */
export function signalZomeToEventType(zome: string): RepositoryEventType | null {
  switch (zome) {
    case 'activities':
      return 'activities_changed';
    case 'profiles':
      return 'profile_changed';
    case 'social':
      return 'social_changed';
    case 'clubs':
      return 'clubs_changed';
    default:
      return null;
  }
}

// -------------------------------------------------------- base64 (session) ---

/** Standard (RFC 4648, padded) base64 → bytes. Used for broker-issued cap secrets. */
export function standardBase64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
  return out;
}

/** Bytes → standard (RFC 4648, padded) base64. Used to send the public signing key. */
export function bytesToStandardBase64(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 1) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}
