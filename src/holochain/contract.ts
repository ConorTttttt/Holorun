/**
 * TrailMesh wire contract (TypeScript mirror of `crates/trailmesh_api/src/lib.rs` and the
 * integrity entry structs). OWNER: Agent 5 (frontend integration). Binding spec:
 * `docs/API_CONTRACT.md`.
 *
 * All structs are snake_case MessagePack maps. Hashes are raw 39-byte Uint8Arrays on the wire;
 * timestamps are i64 microseconds since the Unix epoch.
 *
 * This module must stay dependency-free (plain constants + types) because the Node-side dev
 * session broker (Vite plugin) imports `UI_CALLABLE_FUNCTIONS` from it.
 */

/** Raw 39-byte Holochain hash as it crosses the wire. */
export type WireHash = Uint8Array;
export type WireActionHash = WireHash;
export type WireEntryHash = WireHash;
export type WireAgentPubKey = WireHash;
/** Holochain `Timestamp`: i64 microseconds since the Unix epoch. */
export type WireTimestamp = number;

export const INSTALLED_APP_ID = 'trailmesh' as const;
export const ROLE_NAME = 'trailmesh' as const;
/** Second role: encrypted sharing with approved followers (docs/PRIVATE_SHARING.md). */
export const SHARING_ROLE_NAME = 'sharing' as const;
/** The only coordinator zome of the `sharing` role. No trailmesh coordinator may use this name. */
export const SHARING_ZOME = 'sharing' as const;
export const DNA_NAME = 'trailmesh' as const;
export const INTEGRITY_ZOME_NAME = 'trailmesh_integrity' as const;

export const ZOME_ACTIVITIES = 'activities' as const;
export const ZOME_PROFILES = 'profiles' as const;
export const ZOME_SOCIAL = 'social' as const;
export const ZOME_CLUBS = 'clubs' as const;

export type TrailMeshZomeName =
  | typeof ZOME_ACTIVITIES
  | typeof ZOME_PROFILES
  | typeof ZOME_SOCIAL
  | typeof ZOME_CLUBS;

export const COORDINATOR_ZOMES: readonly TrailMeshZomeName[] = [
  ZOME_ACTIVITIES,
  ZOME_PROFILES,
  ZOME_SOCIAL,
  ZOME_CLUBS,
] as const;

/**
 * Every coordinator function the UI session may call. MUST equal
 * `trailmesh_api::UI_CALLABLE_FUNCTIONS` (same order). The dev session broker grants a
 * signing capability for exactly these functions (least privilege).
 */
export const UI_CALLABLE_FUNCTIONS: ReadonlyArray<readonly [zome: string, fn: string]> = [
  ['activities', 'create_activity'],
  ['activities', 'get_activity'],
  ['activities', 'get_activity_history'],
  ['activities', 'update_activity'],
  ['activities', 'delete_activity'],
  ['activities', 'list_my_activities'],
  ['activities', 'list_activities_by_author'],
  ['activities', 'list_recent_public_activities'],
  ['profiles', 'get_my_profile'],
  ['profiles', 'upsert_profile'],
  ['profiles', 'get_profile'],
  ['profiles', 'get_profiles'],
  ['profiles', 'list_profiles'],
  ['social', 'follow'],
  ['social', 'unfollow'],
  ['social', 'get_following'],
  ['social', 'get_followers'],
  ['social', 'add_kudos'],
  ['social', 'remove_kudos'],
  ['social', 'get_kudos'],
  ['social', 'add_comment'],
  ['social', 'list_comments'],
  ['social', 'delete_comment'],
  ['social', 'get_social_summaries'],
  ['social', 'get_following_feed'],
  ['clubs', 'create_club'],
  ['clubs', 'update_club'],
  ['clubs', 'get_club'],
  ['clubs', 'list_clubs'],
  ['clubs', 'join_club'],
  ['clubs', 'leave_club'],
  ['clubs', 'list_club_members'],
  ['clubs', 'list_my_clubs'],
  ['clubs', 'get_club_feed'],
] as const;

/**
 * Functions of the `sharing` role's only coordinator the UI may call. Granted with a separate
 * capability on the sharing cell. A unit test checks each one exists in the Rust source and that
 * no test-only `probe_` function is listed.
 */
export const SHARING_CALLABLE_FUNCTIONS: ReadonlyArray<readonly [zome: string, fn: string]> = [
  ['sharing', 'enable_sharing'],
  ['sharing', 'set_private_profile'],
  ['sharing', 'get_sharing_info'],
  ['sharing', 'request_access'],
  ['sharing', 'withdraw_request'],
  ['sharing', 'list_my_access'],
  ['sharing', 'list_requests'],
  ['sharing', 'approve_request'],
  ['sharing', 'dismiss_request'],
  ['sharing', 'remove_follower'],
  ['sharing', 'list_followers'],
  ['sharing', 'collect_keys'],
  ['sharing', 'publish_sealed'],
  ['sharing', 'withdraw_sealed'],
  ['sharing', 'list_published'],
  ['sharing', 'list_sealed'],
] as const;

/** Bounds enforced server-side (API contract §7, §10). */
export const LIMITS = {
  discoveryMaxDays: 60,
  pageLimitMax: 100,
  directoryLimitMax: 200,
  batchMax: 100,
  commentMaxBytes: 2000,
  routeMaxSegments: 16,
  routeMaxPointsTotal: 512,
  elevationMaxSamples: 128,
} as const;

// ------------------------------------------------------------------ enums ---

export type WireActivityType =
  | 'running'
  | 'road_cycling'
  | 'mountain_biking'
  | 'gravel_cycling'
  | 'walking'
  | 'hiking'
  | 'swimming'
  | 'indoor_cycling'
  | 'other';

export type WireActivityVisibility = 'private' | 'followers' | 'club' | 'public';
export type WireRestrictedVisibility = 'private' | 'followers' | 'club';
export type WireSharingStatus = 'published' | 'private' | 'restricted_unavailable';
export type WireUnitPreference = 'metric' | 'imperial';
export type WireGetStrategy = 'local' | 'network';

// ---------------------------------------------------------- entry structs ---

export interface WirePublicRoute {
  segments: Array<Array<[number, number]>>;
}

export interface WireActivitySummary {
  title: string;
  description: string;
  activity_type: WireActivityType;
  started_at: WireTimestamp;
  distance_metres: number;
  moving_time_sec: number;
  elapsed_time_sec: number;
  elevation_gain_metres: number;
  avg_speed_mps: number;
  max_speed_mps: number;
  avg_heart_rate_bpm: number | null;
  avg_power_watts: number | null;
  avg_cadence_rpm: number | null;
  route: WirePublicRoute | null;
  elevation_profile: number[];
  source_device: string | null;
  edited_totals: boolean;
  hide_biometrics: boolean;
  hide_map: boolean;
}

export interface WireAthleteProfile {
  display_name: string;
  bio: string;
  location: string | null;
  avatar_url: string | null;
  favourite_sports: WireActivityType[];
}

export interface WireWeeklySportGoals {
  running_km: number;
  cycling_km: number;
  hiking_walking_km: number;
}

export interface WireProfilePreferences {
  unit_preference: WireUnitPreference;
  weekly_distance_goal_km: number;
  weekly_goals_by_sport: WireWeeklySportGoals | null;
}

export interface WireClub {
  name: string;
  description: string;
  location: string;
  sport: WireActivityType;
}

// ------------------------------------------------------------------- DTOs ---

export interface WireRecordMeta {
  original_action_hash: WireActionHash;
  action_hash: WireActionHash;
  entry_hash: WireEntryHash;
  author: WireAgentPubKey;
  created_at: WireTimestamp;
  updated_at: WireTimestamp | null;
}

export interface WireActivityRecord {
  meta: WireRecordMeta;
  summary: WireActivitySummary;
  visibility: WireActivityVisibility;
  sharing_status: WireSharingStatus;
  club_hash: WireActionHash | null;
}

export interface WireCreateActivityInput {
  summary: WireActivitySummary;
  visibility: WireActivityVisibility;
  club_hash: WireActionHash | null;
  confirm_public: boolean;
}

export interface WireUpdateActivityInput {
  original_action_hash: WireActionHash;
  previous_action_hash: WireActionHash;
  summary: WireActivitySummary;
  visibility: WireActivityVisibility;
  club_hash: WireActionHash | null;
  confirm_public: boolean;
}

export interface WireUpdateActivityOutput {
  record: WireActivityRecord;
  replaced_original_action_hash: WireActionHash | null;
}

export interface WireGetActivityInput {
  original_action_hash: WireActionHash;
  strategy: WireGetStrategy;
}

export interface WireListMyActivitiesInput {
  activity_type: WireActivityType | null;
}

export interface WireListByAuthorInput {
  author: WireAgentPubKey;
  activity_type: WireActivityType | null;
  before: WireTimestamp | null;
  limit: number;
  strategy: WireGetStrategy;
}

export interface WireDiscoveryInput {
  before: WireTimestamp | null;
  max_days: number;
  limit: number;
  activity_type: WireActivityType | null;
  strategy: WireGetStrategy;
}

export interface WireActivityPage {
  items: WireActivityRecord[];
  next_before: WireTimestamp | null;
}

export interface WireProfileRecord {
  meta: WireRecordMeta;
  profile: WireAthleteProfile;
  preferences: WireProfilePreferences | null;
}

export interface WireUpsertProfileInput {
  profile: WireAthleteProfile;
  preferences: WireProfilePreferences;
}

export interface WireGetProfileInput {
  agent: WireAgentPubKey;
  strategy: WireGetStrategy;
}

export interface WireListProfilesInput {
  limit: number;
}

export interface WireKudosInfo {
  giver: WireAgentPubKey;
  link_action_hash: WireActionHash;
  created_at: WireTimestamp;
}

export interface WireCommentRecord {
  meta: WireRecordMeta;
  activity_hash: WireActionHash;
  body: string;
}

export interface WireAddCommentInput {
  activity_hash: WireActionHash;
  body: string;
}

export interface WireSocialSummary {
  activity_hash: WireActionHash;
  kudos: WireKudosInfo[];
  comment_count: number;
}

export interface WireFeedInput {
  before: WireTimestamp | null;
  limit: number;
}

// ------------------------------------------------------------- sharing role ---

export type WireSealedKind = 'profile' | 'activity';

export interface WireSharingInfo {
  agent: WireAgentPubKey;
  enabled: boolean;
  private_profile: boolean;
}

export interface WireSharingAccess {
  owner: WireAgentPubKey;
  /** Approved at least once; the owner may have removed this agent since. */
  approved: boolean;
}

export interface WireSharingRequest {
  request: WireActionHash;
  requester: WireAgentPubKey;
  requested_at: WireTimestamp;
}

export interface WirePublishSealedInput {
  kind: WireSealedKind;
  reference: Uint8Array;
  body: Uint8Array;
}

export interface WireListSealedInput {
  owner: WireAgentPubKey;
  kind: WireSealedKind;
  limit: number;
}

export interface WireSealedView {
  record: WireActionHash;
  entry_hash: WireHash;
  created_at: WireTimestamp;
  epoch: number;
  /** Null when this agent holds no key for it. Content is untrusted (`sealedContent.ts`). */
  opened: { kind: WireSealedKind; body: Uint8Array } | null;
}

export interface WireClubRecord {
  meta: WireRecordMeta;
  club: WireClub;
  member_count: number;
  is_member: boolean;
}

export interface WireUpdateClubInput {
  original_action_hash: WireActionHash;
  previous_action_hash: WireActionHash;
  club: WireClub;
}

export interface WireListClubsInput {
  limit: number;
}

export interface WireClubFeedInput {
  club_hash: WireActionHash;
  limit: number;
}

/** `TrailMeshSignal` (post_commit). Hashes only, never entry content. */
export interface WireLocalChangeSignal {
  type: 'local_change';
  zome: string;
  kind: 'create' | 'update' | 'delete' | 'create_link' | 'delete_link' | string;
  action_hash: WireActionHash;
}
export type WireTrailMeshSignal = WireLocalChangeSignal;

// ---------------------------------------------------- function signatures ---

/** Input/output types per callable function (compile-time map for `callZome` wrappers). */
export interface ZomeFunctionMap {
  'activities.create_activity': [WireCreateActivityInput, WireActivityRecord];
  'activities.get_activity': [WireGetActivityInput, WireActivityRecord | null];
  'activities.get_activity_history': [WireActionHash, WireActivityRecord[]];
  'activities.update_activity': [WireUpdateActivityInput, WireUpdateActivityOutput];
  'activities.delete_activity': [WireActionHash, null];
  'activities.list_my_activities': [WireListMyActivitiesInput, WireActivityRecord[]];
  'activities.list_activities_by_author': [WireListByAuthorInput, WireActivityRecord[]];
  'activities.list_recent_public_activities': [WireDiscoveryInput, WireActivityPage];
  'profiles.get_my_profile': [null, WireProfileRecord | null];
  'profiles.upsert_profile': [WireUpsertProfileInput, WireProfileRecord];
  'profiles.get_profile': [WireGetProfileInput, WireProfileRecord | null];
  'profiles.get_profiles': [WireAgentPubKey[], WireProfileRecord[]];
  'profiles.list_profiles': [WireListProfilesInput, WireProfileRecord[]];
  'social.follow': [WireAgentPubKey, null];
  'social.unfollow': [WireAgentPubKey, null];
  'social.get_following': [WireAgentPubKey, WireAgentPubKey[]];
  'social.get_followers': [WireAgentPubKey, WireAgentPubKey[]];
  'social.add_kudos': [WireActionHash, WireKudosInfo[]];
  'social.remove_kudos': [WireActionHash, WireKudosInfo[]];
  'social.get_kudos': [WireActionHash, WireKudosInfo[]];
  'social.add_comment': [WireAddCommentInput, WireCommentRecord];
  'social.list_comments': [WireActionHash, WireCommentRecord[]];
  'social.delete_comment': [WireActionHash, null];
  'social.get_social_summaries': [WireActionHash[], WireSocialSummary[]];
  'social.get_following_feed': [WireFeedInput, WireActivityRecord[]];
  'clubs.create_club': [WireClub, WireClubRecord];
  'clubs.update_club': [WireUpdateClubInput, WireClubRecord];
  'clubs.get_club': [WireActionHash, WireClubRecord | null];
  'clubs.list_clubs': [WireListClubsInput, WireClubRecord[]];
  'clubs.join_club': [WireActionHash, WireClubRecord];
  'clubs.leave_club': [WireActionHash, WireClubRecord];
  'clubs.list_club_members': [WireActionHash, WireAgentPubKey[]];
  'clubs.list_my_clubs': [null, WireClubRecord[]];
  'clubs.get_club_feed': [WireClubFeedInput, WireActivityRecord[]];
  'sharing.enable_sharing': [null, null];
  'sharing.set_private_profile': [boolean, null];
  'sharing.get_sharing_info': [WireAgentPubKey[], WireSharingInfo[]];
  'sharing.request_access': [WireAgentPubKey, WireActionHash];
  'sharing.withdraw_request': [WireAgentPubKey, null];
  'sharing.list_my_access': [null, WireSharingAccess[]];
  'sharing.list_requests': [null, WireSharingRequest[]];
  'sharing.approve_request': [WireActionHash, null];
  'sharing.dismiss_request': [WireActionHash, null];
  'sharing.remove_follower': [WireAgentPubKey, null];
  'sharing.list_followers': [null, WireAgentPubKey[]];
  'sharing.collect_keys': [WireAgentPubKey, number];
  'sharing.publish_sealed': [WirePublishSealedInput, WireActionHash];
  'sharing.withdraw_sealed': [Uint8Array, null];
  'sharing.list_published': [null, Uint8Array[]];
  'sharing.list_sealed': [WireListSealedInput, WireSealedView[]];
}

export type ZomeFunctionKey = keyof ZomeFunctionMap;
export type ZomeInput<K extends ZomeFunctionKey> = ZomeFunctionMap[K][0];
export type ZomeOutput<K extends ZomeFunctionKey> = ZomeFunctionMap[K][1];
