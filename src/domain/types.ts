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
  /** Compact elevation samples (metres) for feed SVG sparklines */
  elevationProfile?: number[];
  syncState: SyncState;
  /** Device attribution (e.g. "Garmin Forerunner 965", "Wahoo ELEMNT BOLT", "Manual Entry") */
  sourceDevice?: string;
  /** True when headline totals were manually adjusted after GPS recording/import */
  editedTotals?: boolean;
  /** Granular sharing switch: omit HR, power, and cadence from shared views */
  hideBiometrics?: boolean;
  /** Granular sharing switch: hide route map completely from shared views (totals only) */
  hideMap?: boolean;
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
  dnaRoleName?: string;
  networkSeed?: string;
}

export type GetStrategy = 'local' | 'network';
export type BackendMode = 'local_demo' | 'holochain_network';

export interface NetworkStatus {
  mode: BackendMode;
  connected: boolean;
  conductorUrl: string;
  agentPubKey?: AgentPubKeyB64;
  localDemoId: string;
  lastError?: string;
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
  | 'network_changed';

export interface RepositoryEvent {
  type: RepositoryEventType;
  timestamp: number;
}
