//! Zome-call input/output types (the wire contract with the frontend).
//!
//! OWNER: lead architect. Mirrors docs/API_CONTRACT.md and
//! src/holochain/contract.ts. All structs serialise with snake_case field names
//! (MessagePack maps); the TypeScript layer converts to the camelCase domain types.
//!
//! Timestamps are Holochain `Timestamp` (i64 microseconds since the Unix epoch).
//! The frontend boundary converts: ms = floor(us / 1000), us = ms * 1000.

use hdi::prelude::*;
pub use trailmesh_integrity::{
    ActivitySummary, ActivityType, AthleteProfile, Club, ProfilePreferences, PublicRoute,
    RestrictedVisibility, UnitPreference, WeeklySportGoals,
};

// ---------------------------------------------------------------- common ---

/// Derived from signed actions only; never from caller-supplied data.
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
pub struct RecordMeta {
    /// Create action hash: the stable identity of the record.
    pub original_action_hash: ActionHash,
    /// Latest (resolved) Create or Update action hash.
    pub action_hash: ActionHash,
    /// Entry hash of the latest version.
    pub entry_hash: EntryHash,
    /// Author of the Create action.
    pub author: AgentPubKey,
    /// Create action timestamp.
    pub created_at: Timestamp,
    /// Timestamp of the latest Update action, if any.
    pub updated_at: Option<Timestamp>,
}

#[derive(Serialize, Deserialize, Debug, Clone, Copy, PartialEq, Eq, Default)]
#[serde(rename_all = "snake_case")]
pub enum GetStrategy {
    /// Only data already held by this conductor.
    Local,
    /// Ask the network when not held locally (default).
    #[default]
    Network,
}

/// Signal emitted from `post_commit` in every coordinator so the UI can refresh.
/// Contains hashes only, never entry content.
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum TrailMeshSignal {
    LocalChange {
        zome: String,
        /// "create" | "update" | "delete" | "create_link" | "delete_link"
        kind: String,
        action_hash: ActionHash,
    },
}

// ------------------------------------------------------------ activities ---

#[derive(Serialize, Deserialize, Debug, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum ActivityVisibility {
    Private,
    Followers,
    Club,
    Public,
}

#[derive(Serialize, Deserialize, Debug, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum SharingStatus {
    /// PublicActivity entry on the DHT.
    Published,
    /// Private source-chain entry, visibility `private`.
    Private,
    /// Asked for `followers`/`club`; restricted sharing is unavailable in this
    /// release so the record is kept private (fail closed).
    RestrictedUnavailable,
}

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
pub struct ActivityRecord {
    pub meta: RecordMeta,
    pub summary: ActivitySummary,
    pub visibility: ActivityVisibility,
    pub sharing_status: SharingStatus,
    pub club_hash: Option<ActionHash>,
}

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
pub struct CreateActivityInput {
    pub summary: ActivitySummary,
    pub visibility: ActivityVisibility,
    pub club_hash: Option<ActionHash>,
    /// Must be true to publish (`visibility == Public`): explicit user confirmation.
    pub confirm_public: bool,
}

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
pub struct UpdateActivityInput {
    pub original_action_hash: ActionHash,
    /// Optimistic concurrency: must equal the currently resolved latest action
    /// hash, otherwise `TM_ERR:STALE_UPDATE`.
    pub previous_action_hash: ActionHash,
    pub summary: ActivitySummary,
    pub visibility: ActivityVisibility,
    pub club_hash: Option<ActionHash>,
    pub confirm_public: bool,
}

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
pub struct UpdateActivityOutput {
    pub record: ActivityRecord,
    /// Set when the visibility class changed (public <-> non-public): the old
    /// record was deleted (and its discovery links withdrawn) and a new record
    /// with a new identity was created.
    pub replaced_original_action_hash: Option<ActionHash>,
}

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
pub struct GetActivityInput {
    pub original_action_hash: ActionHash,
    pub strategy: GetStrategy,
}

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
pub struct ListMyActivitiesInput {
    pub activity_type: Option<ActivityType>,
}

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
pub struct ListByAuthorInput {
    pub author: AgentPubKey,
    pub activity_type: Option<ActivityType>,
    /// Only activities that started strictly before this time.
    pub before: Option<Timestamp>,
    /// 1..=100
    pub limit: u32,
    pub strategy: GetStrategy,
}

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
pub struct DiscoveryInput {
    /// Walk day buckets backwards from this time (default: now).
    pub before: Option<Timestamp>,
    /// Maximum number of day buckets to scan, 1..=60.
    pub max_days: u32,
    /// 1..=100
    pub limit: u32,
    pub activity_type: Option<ActivityType>,
    pub strategy: GetStrategy,
}

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
pub struct ActivityPage {
    pub items: Vec<ActivityRecord>,
    /// Pass as `before` to continue (see API_CONTRACT §10). Almost always `Some`;
    /// clients decide when to stop paging. `None` only at the Unix epoch.
    pub next_before: Option<Timestamp>,
}

// -------------------------------------------------------------- profiles ---

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
pub struct ProfileRecord {
    pub meta: RecordMeta,
    pub profile: AthleteProfile,
    /// Only returned for the caller's own profile (private entry).
    pub preferences: Option<ProfilePreferences>,
}

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
pub struct UpsertProfileInput {
    pub profile: AthleteProfile,
    pub preferences: ProfilePreferences,
}

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
pub struct GetProfileInput {
    pub agent: AgentPubKey,
    pub strategy: GetStrategy,
}

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
pub struct ListProfilesInput {
    /// 1..=200
    pub limit: u32,
}

// ---------------------------------------------------------------- social ---

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
pub struct KudosInfo {
    pub giver: AgentPubKey,
    /// CreateLink action hash of the giver's earliest live kudos link.
    pub link_action_hash: ActionHash,
    pub created_at: Timestamp,
}

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
pub struct CommentRecord {
    pub meta: RecordMeta,
    pub activity_hash: ActionHash,
    pub body: String,
}

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
pub struct AddCommentInput {
    pub activity_hash: ActionHash,
    pub body: String,
}

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
pub struct SocialSummary {
    pub activity_hash: ActionHash,
    /// Deduplicated by giver.
    pub kudos: Vec<KudosInfo>,
    pub comment_count: u32,
}

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
pub struct FeedInput {
    pub before: Option<Timestamp>,
    /// 1..=100
    pub limit: u32,
}

// ----------------------------------------------------------------- clubs ---

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
pub struct ClubRecord {
    pub meta: RecordMeta,
    pub club: Club,
    /// Distinct live members (derived from membership links).
    pub member_count: u32,
    /// Whether the calling agent is a member.
    pub is_member: bool,
}

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
pub struct UpdateClubInput {
    pub original_action_hash: ActionHash,
    pub previous_action_hash: ActionHash,
    pub club: Club,
}

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
pub struct ListClubsInput {
    /// 1..=200
    pub limit: u32,
}

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
pub struct ClubFeedInput {
    pub club_hash: ActionHash,
    /// 1..=100
    pub limit: u32,
}

// ------------------------------------------------------- function lists ---

/// Every coordinator function the UI session may call. The dev launcher grants
/// a signing capability for exactly these (least privilege) and the frontend
/// contract test asserts the TypeScript list matches.
pub const UI_CALLABLE_FUNCTIONS: &[(&str, &str)] = &[
    ("activities", "create_activity"),
    ("activities", "get_activity"),
    ("activities", "get_activity_history"),
    ("activities", "update_activity"),
    ("activities", "delete_activity"),
    ("activities", "list_my_activities"),
    ("activities", "list_activities_by_author"),
    ("activities", "list_recent_public_activities"),
    ("profiles", "get_my_profile"),
    ("profiles", "upsert_profile"),
    ("profiles", "get_profile"),
    ("profiles", "get_profiles"),
    ("profiles", "list_profiles"),
    ("social", "follow"),
    ("social", "unfollow"),
    ("social", "get_following"),
    ("social", "get_followers"),
    ("social", "add_kudos"),
    ("social", "remove_kudos"),
    ("social", "get_kudos"),
    ("social", "add_comment"),
    ("social", "list_comments"),
    ("social", "delete_comment"),
    ("social", "get_social_summaries"),
    ("social", "get_following_feed"),
    ("clubs", "create_club"),
    ("clubs", "update_club"),
    ("clubs", "get_club"),
    ("clubs", "list_clubs"),
    ("clubs", "join_club"),
    ("clubs", "leave_club"),
    ("clubs", "list_club_members"),
    ("clubs", "list_my_clubs"),
    ("clubs", "get_club_feed"),
];

/// Every function of the `sharing` role's coordinator the UI session may call, on the sharing
/// cell only. Must match `SHARING_CALLABLE_FUNCTIONS` in `src/holochain/contract.ts`.
pub const SHARING_CALLABLE_FUNCTIONS: &[(&str, &str)] = &[
    ("sharing", "enable_sharing"),
    ("sharing", "set_private_profile"),
    ("sharing", "get_sharing_info"),
    ("sharing", "request_access"),
    ("sharing", "withdraw_request"),
    ("sharing", "list_my_access"),
    ("sharing", "list_requests"),
    ("sharing", "approve_request"),
    ("sharing", "dismiss_request"),
    ("sharing", "remove_follower"),
    ("sharing", "list_followers"),
    ("sharing", "collect_keys"),
    ("sharing", "publish_sealed"),
    ("sharing", "withdraw_sealed"),
    ("sharing", "list_published"),
    ("sharing", "list_sealed"),
];
