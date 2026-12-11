//! Athlete profile entries and validation.
//!
//! OWNER: Agent 3 (social) owns the validation function BODIES. Struct
//! definitions are the shared contract (lead architect).

use crate::types::*;
use hdi::prelude::*;

/// Public profile fields. Athlete identity is the authoring AgentPubKey.
#[hdk_entry_helper]
#[derive(Clone, PartialEq)]
pub struct AthleteProfile {
    pub display_name: String,
    pub bio: String,
    /// Coarse, user-chosen public location label (e.g. a city). Optional.
    pub location: Option<String>,
    /// `https://` URL only; no data: or javascript: URLs.
    pub avatar_url: Option<String>,
    pub favourite_sports: Vec<ActivityType>,
}

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
pub struct WeeklySportGoals {
    pub running_km: f64,
    pub cycling_km: f64,
    pub hiking_walking_km: f64,
}

/// Personal preferences kept as a PRIVATE source-chain entry.
#[hdk_entry_helper]
#[derive(Clone, PartialEq)]
pub struct ProfilePreferences {
    pub unit_preference: UnitPreference,
    pub weekly_distance_goal_km: f64,
    pub weekly_goals_by_sport: Option<WeeklySportGoals>,
}

pub fn validate_profile_fields(_p: &AthleteProfile) -> ExternResult<ValidateCallbackResult> {
    Ok(ValidateCallbackResult::Valid)
}

pub fn validate_preferences_fields(_p: &ProfilePreferences) -> ExternResult<ValidateCallbackResult> {
    Ok(ValidateCallbackResult::Valid)
}

pub fn validate_create_profile(
    _action: &TypedAction<CreateData>,
    _entry: &AthleteProfile,
) -> ExternResult<ValidateCallbackResult> {
    Ok(ValidateCallbackResult::Valid)
}

pub fn validate_update_profile(
    _action: &TypedAction<UpdateData>,
    _entry: &AthleteProfile,
) -> ExternResult<ValidateCallbackResult> {
    Ok(ValidateCallbackResult::Valid)
}

pub fn validate_update_preferences(
    _action: &TypedAction<UpdateData>,
) -> ExternResult<ValidateCallbackResult> {
    Ok(ValidateCallbackResult::Valid)
}

/// Profiles and preferences cannot be deleted (update them instead).
pub fn validate_delete_profile(
    _action: &TypedAction<DeleteData>,
    _original: &Action,
) -> ExternResult<ValidateCallbackResult> {
    invalid("PROFILE_DELETE_FORBIDDEN", "profiles cannot be deleted; update them instead")
}

/// base = author AgentPubKey, target = AthleteProfile create authored by the same agent.
pub fn validate_create_agent_to_profile(
    _action: &TypedAction<CreateLinkData>,
) -> ExternResult<ValidateCallbackResult> {
    Ok(ValidateCallbackResult::Valid)
}

/// base = profile_shard_path(profile_shard_for(author)), target = author AgentPubKey.
pub fn validate_create_profile_directory(
    _action: &TypedAction<CreateLinkData>,
) -> ExternResult<ValidateCallbackResult> {
    Ok(ValidateCallbackResult::Valid)
}
