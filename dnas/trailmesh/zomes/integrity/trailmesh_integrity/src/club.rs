//! Club entries and membership validation.
//!
//! OWNER: Agent 3 (social) owns the validation function BODIES. Struct
//! definitions are the shared contract (lead architect).

use crate::types::*;
use hdi::prelude::*;

/// Public club metadata. The creator is the authoring agent. Member counts are
/// derived from membership links, never stored.
#[hdk_entry_helper]
#[derive(Clone, PartialEq)]
pub struct Club {
    pub name: String,
    pub description: String,
    pub location: String,
    pub sport: ActivityType,
}

pub fn validate_club_fields(_c: &Club) -> ExternResult<ValidateCallbackResult> {
    Ok(ValidateCallbackResult::Valid)
}

pub fn validate_create_club(
    _action: &TypedAction<CreateData>,
    _entry: &Club,
) -> ExternResult<ValidateCallbackResult> {
    Ok(ValidateCallbackResult::Valid)
}

/// Only the club creator may update club metadata; original must be a Create.
pub fn validate_update_club(
    _action: &TypedAction<UpdateData>,
    _entry: &Club,
) -> ExternResult<ValidateCallbackResult> {
    Ok(ValidateCallbackResult::Valid)
}

/// Only the club creator may delete (archive) a club.
pub fn validate_delete_club(
    _action: &TypedAction<DeleteData>,
    _original: &Action,
) -> ExternResult<ValidateCallbackResult> {
    Ok(ValidateCallbackResult::Valid)
}

/// base = club_shard_path(club_shard_for(target)), target = Club create by author.
pub fn validate_create_club_directory(
    _action: &TypedAction<CreateLinkData>,
) -> ExternResult<ValidateCallbackResult> {
    Ok(ValidateCallbackResult::Valid)
}

/// base = Club create, target = member AgentPubKey (== author). Self-join only.
pub fn validate_create_club_to_members(
    _action: &TypedAction<CreateLinkData>,
) -> ExternResult<ValidateCallbackResult> {
    Ok(ValidateCallbackResult::Valid)
}

/// base = member AgentPubKey (== author), target = Club create.
pub fn validate_create_agent_to_clubs(
    _action: &TypedAction<CreateLinkData>,
) -> ExternResult<ValidateCallbackResult> {
    Ok(ValidateCallbackResult::Valid)
}

/// Membership/directory links may be deleted only by their creator (leave club).
pub fn validate_delete_club_link(
    _original: &TypedAction<CreateLinkData>,
    _action: &TypedAction<DeleteLinkData>,
) -> ExternResult<ValidateCallbackResult> {
    Ok(ValidateCallbackResult::Valid)
}
