/**
 * Holochain 0.7-aligned domain types for TrailMesh v0.2.
 *
 * Architectural rule:
 * - Author and timestamps live exclusively in `RecordMeta` (matching Holochain Action headers),
 *   never inside entry payload structs.
 * - Public summaries (`ActivityEntry`) are strictly separated from local-only raw GPS/sensor
 *   telemetry (`PrivateActivityData`) keyed by `originalActionHash`.
 * - Social interactions (`KudosLink`, `CommentRecord`, `FollowLink`) are modelled as separate
 *   records/links because remote agents cannot mutate an author's source-chain entries.
 */

declare const ActionHashBrand: unique symbol;
declare const EntryHashBrand: unique symbol;
declare const AgentPubKeyBrand: unique symbol;

export type ActionHashB64 = string & { readonly [ActionHashBrand]: 'ActionHashB64' };
export type EntryHashB64 = string & { readonly [EntryHashBrand]: 'EntryHashB64' };
export type AgentPubKeyB64 = string & { readonly [AgentPubKeyBrand]: 'AgentPubKeyB64' };

export function asActionHash(value: string): ActionHashB64 {
  return value as ActionHashB64;
}

export function asEntryHash(value: string): EntryHashB64 {
  return value as EntryHashB64;
}

export function asAgentPubKey(value: string): AgentPubKeyB64 {
  return value as AgentPubKeyB64;
}

export interface RecordMeta {
  originalActionHash: ActionHashB64;
  actionHash: ActionHashB64;
  entryHash: EntryHashB64;
  author: AgentPubKeyB64;
  createdAt: number;
  updatedAt?: number;
}

export interface HolochainRecord<T> {
  meta: RecordMeta;
  entry: T;
}

export type ActivityType =
  | 'running'
  | 'road_cycling'
  | 'mountain_biking'
  | 'gravel_cycling'
  | 'walking'
  | 'hiking'
  | 'swimming'
  | 'indoor_cycling'
  | 'other';

export const ALL_ACTIVITY_TYPES: readonly ActivityType[] = [
  'running',
  'road_cycling',
  'gravel_cycling',
  'mountain_biking',
  'hiking',
  'walking',
  'swimming',
  'indoor_cycling',
  'other',
] as const;

export type ActivityVisibility = 'private' | 'followers' | 'club' | 'public';

export const ALL_VISIBILITIES: readonly ActivityVisibility[] = [
  'private',
  'followers',
  'club',
  'public',
] as const;

export type SyncState = 'local_private' | 'published_dht';
export type UnitPreference = 'metric' | 'imperial';

export interface GPSPoint {
  lat: number;
  lng: number;
  ele?: number;
  /** Unix timestamp in milliseconds */
  time: number;
  hr?: number;
  power?: number;
  cadence?: number;
}

/**
 * Public / shareable activity summary entry.
 * Intentionally omits `author` and `createdAt` (stored in RecordMeta).
 */
export interface ActivityEntry {
  title: string;
  description: string;
  activityType: ActivityType;
  startedAt: number;
  distanceMetres: number;
  movingTimeSec: number;
  elapsedTimeSec: number;
  elevationGainMetres: number;
  avgSpeedMps: number;
  maxSpeedMps: number;
  avgHeartRateBpm?: number;
  avgPowerWatts?: number;
  avgCadenceRpm?: number;
  visibility: ActivityVisibility;
  clubId?: string;
  /** Simplified [lng, lat] polyline safe for sharing / previews */
  publicRoutePoints?: Array<[number, number]>;
  /**
   * Disconnected [lng, lat] route segments (v0.3). Privacy-zone masking splits the
   * route here so a removed section is never bridged by a connecting line.
   * When present, renderers must draw segments separately and prefer this over
   * `publicRoutePoints`.
   */
  publicRouteSegments?: Array<Array<[number, number]>>;
  /** Compact elevation samples (metres) for feed SVG sparklines */
  elevationProfile?: number[];
  syncState: SyncState;
  /** Device attribution (e.g. "Garmin Forerunner 965", "Wahoo ELEMNT BOLT", "Manual Entry") */
  sourceDevice?: string;
  /** True when headline totals were manually adjusted after GPS recording/import */
  editedTotals?: boolean;
  /** Omit average HR, power and cadence from shared views. Defaults to on when first shared. */
  hideBiometrics?: boolean;
  /** Granular sharing switch: hide route map completely from shared views (totals only) */
  hideMap?: boolean;
  /**
   * Holochain Network Mode only (v0.3): how this record is actually stored.
   * `shared_followers` = private record with an encrypted copy for approved followers.
   * `restricted_unavailable` = followers/club requested but not shared with anyone (follower
   * sharing is off or failed; club sharing is not implemented): kept private (fail closed).
   */
  sharingStatus?: SharingStatus;
}

export type SharingStatus = 'published' | 'shared_followers' | 'private' | 'restricted_unavailable';

/** Network Mode: this athlete's own private-sharing settings. */
export interface FollowerSharingStatus {
  /** Follower sharing was turned on, so requests can be received and approved. */
  enabled: boolean;
  privateProfile: boolean;
}

/** Someone asking for private access. */
export interface FollowRequest {
  request: ActionHashB64;
  requester: AgentPubKeyB64;
  requestedAt: number;
}

/**
 * Local-only raw telemetry store keyed by `originalActionHash`.
 * Never automatically published to the public DHT.
 */
export interface PrivateActivityData {
  rawGpsTrack: GPSPoint[];
  originalFileName?: string;
  originalFileFormat?: string;
  privacyZoneApplied: boolean;
  maskedPointCount?: number;
}

export interface PrivacyZone {
  id: string;
  label: string;
  trueLat: number;
  trueLng: number;
  maskedCenterLat: number;
  maskedCenterLng: number;
  radiusMetres: number;
  enabled: boolean;
  createdAt: number;
}

/**
 * Personal figures for on-device training analytics. Device-local only: kept in the vault and
 * never part of a profile, entry, link, signal or zome payload.
 */
export interface TrainingSettings {
  maxHeartRateBpm?: number;
  restingHeartRateBpm?: number;
  /** Cycling functional threshold power. */
  thresholdPowerWatts?: number;
}

/** Repeats on chosen weekdays, every 1 to 4 weeks. */
export interface WeeklyRepeat {
  everyWeeks: number;
  /** 0 = Monday … 6 = Sunday. */
  weekdays: number[];
  /** Last possible date (`YYYY-MM-DD`), included. Absent: repeats until deleted. */
  until?: string;
}

/**
 * A workout the athlete intends to do. Device-local only: kept in the vault and never part of
 * an entry, link, signal or zome payload.
 */
export interface PlannedWorkout {
  id: string;
  activityType: ActivityType;
  /** Local calendar date (`YYYY-MM-DD`) of the workout, or the earliest date when it repeats. */
  date: string;
  repeat?: WeeklyRepeat;
  distanceMetres?: number;
  durationSec?: number;
  note?: string;
  /** Dates of a repeating plan that the athlete called off. */
  skippedDates?: string[];
  /** Dates ticked by hand. Dates completed by a recorded activity are not stored. */
  doneDates?: string[];
}

export interface PlannedWorkoutChange {
  /** Added, or replaces the plan with the same id. */
  put?: PlannedWorkout[];
  remove?: string[];
}

export interface VaultEncryptionConfig {
  enabled: boolean;
  saltB64: string;
  iterations: number;
  verifierIvB64: string;
  verifierCipherB64: string;
  enabledAt: number;
}

export interface EncryptedPayload {
  encrypted: true;
  ivB64: string;
  cipherB64: string;
}

export type PrivateTelemetryStatus = 'stored' | 'encrypted' | 'locked' | 'none';

export interface VaultSummary {
  totalLocalActivities: number;
  storedRawTelemetryTracks: number;
  privateOnlyActivities: number;
  restrictedActivities: number;
  publicActivities: number;
  publishedPublicSummaries: number;
  estimatedBytesUsed: number;
  storageQuotaBytes?: number;
  encryptionEnabled: boolean;
  vaultUnlocked: boolean;
  telemetryStatusByHash: Record<string, PrivateTelemetryStatus>;
  privacyZoneAppliedByHash: Record<string, boolean>;
  maskedPointCountByHash: Record<string, number>;
  activePrivacyZoneCount: number;
}

export interface KudosLink {
  actionHash: ActionHashB64;
  activityHash: ActionHashB64;
  author: AgentPubKeyB64;
  createdAt: number;
}

export interface CommentPayload {
  activityHash: ActionHashB64;
  body: string;
}

export type CommentRecord = HolochainRecord<CommentPayload>;

export interface FollowLink {
  follower: AgentPubKeyB64;
  following: AgentPubKeyB64;
  createdAt: number;
}

/**
 * How an athlete is hidden on this device. `muted`: their activities stay out of feeds and
 * Explore. `blocked`: their comments, kudos, profile and clubs are hidden as well.
 */
export type HideLevel = 'muted' | 'blocked';

/** Device-local only; never sent to the network. */
export interface HiddenAthlete {
  agent: AgentPubKeyB64;
  level: HideLevel;
  /** Name when hidden, so the list stays readable without fetching their profile. */
  displayName?: string;
  hiddenAt: number;
}

export interface WeeklySportGoals {
  runningKm: number;
  cyclingKm: number;
  hikingWalkingKm: number;
}

export interface AthleteProfileEntry {
  displayName: string;
  bio: string;
  location?: string;
  avatarUrl?: string;
  favouriteSports: ActivityType[];
  unitPreference: UnitPreference;
  weeklyDistanceGoalKm: number;
  weeklyGoalsBySport?: WeeklySportGoals;
}

export interface ClubEntry {
  name: string;
  description: string;
  location: string;
  sport: ActivityType;
  memberCount: number;
  /** v0.3: whether the current agent is a member (derived, never stored). */
  isMember?: boolean;
  dnaRoleName?: string;
  networkSeed?: string;
}

/** v0.3: fields a user may set when creating/updating a club. */
export interface ClubInput {
  name: string;
  description: string;
  location: string;
  sport: ActivityType;
}

export type GetStrategy = 'local' | 'network';
export type BackendMode = 'local_demo' | 'holochain_network';

export type RuntimeConnectionState =
  | 'idle'
  | 'connecting'
  | 'connected'
  | 'reconnecting'
  | 'disconnected'
  | 'error';

/** Typed, user-safe error codes (never raw conductor strings). */
export type NetworkErrorCode =
  | 'SESSION_ENDPOINT_UNREACHABLE'
  | 'SESSION_REJECTED'
  | 'APP_NOT_INSTALLED'
  | 'AUTHENTICATION_FAILED'
  | 'INVALID_CONFIGURATION'
  | 'CONNECTION_TIMEOUT'
  | 'CONNECTION_LOST'
  | 'INCOMPATIBLE_APP'
  | 'NOT_CONNECTED'
  | 'NOT_FOUND'
  | 'NOT_AUTHOR'
  | 'STALE_UPDATE'
  | 'CONFIRMATION_REQUIRED'
  | 'INVALID_INPUT'
  | 'VALIDATION_FAILED'
  | 'SELF_FOLLOW'
  | 'TARGET_NOT_PUBLIC'
  | 'LIMIT_EXCEEDED'
  | 'UNSUPPORTED_OPERATION'
  | 'VAULT_LOCKED'
  | 'CONDUCTOR_ERROR';

export interface NetworkStatus {
  mode: BackendMode;
  connected: boolean;
  /** Local runtime session endpoint (Network Mode) or demo placeholder. */
  conductorUrl: string;
  agentPubKey?: AgentPubKeyB64;
  localDemoId: string;
  lastError?: string;
  // ---- v0.3 genuine runtime details (Network Mode only; never fabricated) ----
  connectionState?: RuntimeConnectionState;
  lastErrorCode?: NetworkErrorCode;
  /** App WebSocket URL issued by the local runtime for this session. */
  appWebsocketUrl?: string;
  installedAppId?: string;
  roleName?: string;
  dnaHash?: string;
  /** Development identity label chosen at the local runtime (e.g. alice). */
  runtimeAgentLabel?: string;
  /** Whether every zome function this UI needs is present and callable. */
  appCompatible?: boolean;
  /** Installed mobile app only: false when this build has no servers to reach other people. */
  hasServers?: boolean;
  lastConnectedAt?: number;
  /** Last time a zome call or signal succeeded (local conductor activity). */
  lastActivityAt?: number;
  /**
   * Peer-to-peer observation, only when measurable: number of OTHER agents whose
   * records this conductor has actually retrieved this session. Not a peer count.
   */
  observedRemoteAuthors?: number;
}

export interface ActivityFilter {
  author?: AgentPubKeyB64;
  activityType?: ActivityType | 'all';
  visibility?: ActivityVisibility | 'all';
  excludePrivate?: boolean;
  search?: string;
}

export interface FeedItem {
  record: HolochainRecord<ActivityEntry>;
  authorProfile: HolochainRecord<AthleteProfileEntry> | null;
  kudos: KudosLink[];
  commentCount: number;
  isDemoData: boolean;
}

export interface DemoHubMetadata {
  id: string;
  name: string;
  region: string;
  country: string;
  terrainStyle: string;
  lat: number;
  lng: number;
  baseElevationM: number;
}

export type RepositoryEventType =
  | 'activities_changed'
  | 'profile_changed'
  | 'social_changed'
  | 'privacy_zones_changed'
  | 'vault_changed'
  | 'demo_reset'
  | 'network_changed'
  | 'clubs_changed'
  | 'hidden_athletes_changed';

export interface RepositoryEvent {
  type: RepositoryEventType;
  timestamp: number;
}
