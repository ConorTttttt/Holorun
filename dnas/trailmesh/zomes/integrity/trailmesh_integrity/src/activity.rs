//! Activity entries and their validation.
//!
//! OWNER: Agent 2 (activity engine) owns the validation function BODIES in this
//! file. The struct definitions are the shared contract (lead architect):
//! changing a field changes the DNA hash and the frontend mapping.

use crate::types::*;
use hdi::prelude::*;

/// Public route preview: disconnected polyline segments of `[lng, lat]` pairs.
/// Segments are split wherever a privacy zone (or gap) removed points so a
/// masked section is never bridged by a straight connecting line.
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
pub struct PublicRoute {
    pub segments: Vec<Vec<[f64; 2]>>,
}

/// Shareable activity summary. Never contains raw GPS samples, per-sample
/// biometrics, original files or privacy-zone coordinates. Author and
/// timestamps come from the signed action, never from this struct.
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
pub struct ActivitySummary {
    pub title: String,
    pub description: String,
    pub activity_type: ActivityType,
    /// When the activity started (user data, not action time).
    pub started_at: Timestamp,
    pub distance_metres: f64,
    pub moving_time_sec: f64,
    pub elapsed_time_sec: f64,
    pub elevation_gain_metres: f64,
    pub avg_speed_mps: f64,
    pub max_speed_mps: f64,
    /// Must be `None` when `hide_biometrics` is true.
    pub avg_heart_rate_bpm: Option<f64>,
    pub avg_power_watts: Option<f64>,
    pub avg_cadence_rpm: Option<f64>,
    /// Must be `None` when `hide_map` is true.
    pub route: Option<PublicRoute>,
    /// Must be empty when `hide_map` is true.
    pub elevation_profile: Vec<f64>,
    pub source_device: Option<String>,
    pub edited_totals: bool,
    pub hide_biometrics: bool,
    pub hide_map: bool,
}

/// Explicitly approved, sanitised summary published to the public DHT.
#[hdk_entry_helper]
#[derive(Clone, PartialEq)]
pub struct PublicActivity {
    pub summary: ActivitySummary,
}

/// Owner-only summary kept as a PRIVATE source-chain entry (content is not
/// published; the action metadata is). Used for `private`, and for
/// `followers`/`club` which fail closed in this release.
#[hdk_entry_helper]
#[derive(Clone, PartialEq)]
pub struct PrivateActivity {
    pub summary: ActivitySummary,
    pub visibility: RestrictedVisibility,
    /// Club the owner intended to share with (only meaningful for `Club`).
    pub club_hash: Option<ActionHash>,
}

/// Field-level validation shared by integrity (public) and coordinator (private).
pub fn validate_activity_summary(_summary: &ActivitySummary) -> ExternResult<ValidateCallbackResult> {
    // AGENT 2: implement (finite/non-negative/range checks, string sizes,
    // route segment/point limits and coordinate ranges, hide_map/hide_biometrics
    // consistency, elevation profile limits).
    Ok(ValidateCallbackResult::Valid)
}

pub fn validate_create_public_activity(
    _action: &TypedAction<CreateData>,
    _entry: &PublicActivity,
) -> ExternResult<ValidateCallbackResult> {
    // AGENT 2: implement (summary + serialised size cap).
    Ok(ValidateCallbackResult::Valid)
}

pub fn validate_update_public_activity(
    _action: &TypedAction<UpdateData>,
    _entry: &PublicActivity,
) -> ExternResult<ValidateCallbackResult> {
    // AGENT 2: implement (author == original author; original is a Create of the
    // same entry type, not an Update; summary validation).
    Ok(ValidateCallbackResult::Valid)
}

/// Private entry ops reach validators WITHOUT content: only authorship and
/// action shape can be checked here.
pub fn validate_update_private_activity(
    _action: &TypedAction<UpdateData>,
) -> ExternResult<ValidateCallbackResult> {
    // AGENT 2: implement (author == original author; original is a Create).
    Ok(ValidateCallbackResult::Valid)
}

/// `original` is the action being deleted (already fetched by the dispatcher).
pub fn validate_delete_activity(
    _action: &TypedAction<DeleteData>,
    _original: &Action,
) -> ExternResult<ValidateCallbackResult> {
    // AGENT 2: implement (only the original author; target must be a Create).
    Ok(ValidateCallbackResult::Valid)
}

/// base = author AgentPubKey, target = PublicActivity create, tag = ActivityIndexTag.
pub fn validate_create_agent_to_public_activities(
    _action: &TypedAction<CreateLinkData>,
) -> ExternResult<ValidateCallbackResult> {
    Ok(ValidateCallbackResult::Valid)
}

/// base = activity_day_bucket_hash(started_at), target = PublicActivity create,
/// tag = ActivityIndexTag matching the entry.
pub fn validate_create_activity_day_bucket(
    _action: &TypedAction<CreateLinkData>,
) -> ExternResult<ValidateCallbackResult> {
    Ok(ValidateCallbackResult::Valid)
}

/// Shared rule for deleting any activity index link: only its creator.
pub fn validate_delete_activity_link(
    _original: &TypedAction<CreateLinkData>,
    _action: &TypedAction<DeleteLinkData>,
) -> ExternResult<ValidateCallbackResult> {
    Ok(ValidateCallbackResult::Valid)
}
