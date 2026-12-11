//! Club entries and membership validation.
//!
//! OWNER: Agent 3 (social) owns the validation function BODIES. Struct
//! definitions are the shared contract (lead architect).

use crate::profile::{
    as_action, as_agent, check_delete_of_own_create, check_link_delete_by_creator,
    check_update_of_own_create, field_result, is_create_of_by, required_line, FieldCheck,
};
use crate::types::*;
use crate::UnitEntryTypes;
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

pub(crate) fn check_club(c: &Club) -> FieldCheck {
    if !required_line(&c.name, MAX_CLUB_NAME_BYTES) {
        return Err((
            "CLUB_NAME_INVALID",
            "club name must be 1-80 bytes after trimming, single line",
        ));
    }
    if c.description.len() > MAX_CLUB_DESCRIPTION_BYTES {
        return Err((
            "CLUB_DESCRIPTION_TOO_LONG",
            "club description exceeds the maximum length",
        ));
    }
    if c.location.len() > MAX_LOCATION_BYTES || c.location.chars().any(char::is_control) {
        return Err((
            "LOCATION_INVALID",
            "location is too long or not a single line",
        ));
    }
    Ok(())
}

pub fn validate_club_fields(c: &Club) -> ExternResult<ValidateCallbackResult> {
    field_result(check_club(c))
}

pub fn validate_create_club(
    _action: &TypedAction<CreateData>,
    entry: &Club,
) -> ExternResult<ValidateCallbackResult> {
    // The creator is the signing author; nothing in the entry claims ownership.
    validate_club_fields(entry)
}

/// Only the club creator may update club metadata; original must be a Create.
pub fn validate_update_club(
    action: &TypedAction<UpdateData>,
    entry: &Club,
) -> ExternResult<ValidateCallbackResult> {
    let shape = check_update_of_own_create(action, UnitEntryTypes::Club)?;
    if shape != ValidateCallbackResult::Valid {
        return Ok(shape);
    }
    validate_club_fields(entry)
}

/// Only the club creator may delete (archive) a club.
pub fn validate_delete_club(
    action: &TypedAction<DeleteData>,
    original: &Action,
) -> ExternResult<ValidateCallbackResult> {
    check_delete_of_own_create(action, original)
}

fn club_target(action: &TypedAction<CreateLinkData>) -> Option<ActionHash> {
    as_action(&action.data.target_address)
}

/// base = club_shard_path(club_shard_for(target)), target = Club create by author.
pub fn validate_create_club_directory(
    action: &TypedAction<CreateLinkData>,
) -> ExternResult<ValidateCallbackResult> {
    if !action.data.tag.as_ref().is_empty() {
        return invalid("BAD_LINK_TAG", "club directory link tag must be empty");
    }
    let Some(club) = club_target(action) else {
        return invalid(
            "BAD_LINK_TARGET",
            "club directory target must be an action hash",
        );
    };
    if !is_create_of_by(&club, UnitEntryTypes::Club, action.author())? {
        return invalid(
            "BAD_LINK_TARGET",
            "club directory target must be a club created by the link author",
        );
    }
    let expected: AnyLinkableHash = club_shard_path(club_shard_for(&club))
        .path_entry_hash()?
        .into();
    if action.data.base_address != expected {
        return invalid(
            "BAD_LINK_BASE",
            "club directory base must be the club's shard",
        );
    }
    Ok(ValidateCallbackResult::Valid)
}

fn is_club_create(hash: &AnyLinkableHash) -> ExternResult<bool> {
    match as_action(hash) {
        Some(h) => crate::is_create_of(&h, UnitEntryTypes::Club),
        None => Ok(false),
    }
}

/// base = Club create, target = member AgentPubKey (== author). Self-join only.
pub fn validate_create_club_to_members(
    action: &TypedAction<CreateLinkData>,
) -> ExternResult<ValidateCallbackResult> {
    if as_agent(&action.data.target_address).as_ref() != Some(action.author()) {
        return invalid("NOT_SELF_JOIN", "agents may only add themselves to a club");
    }
    if !action.data.tag.as_ref().is_empty() {
        return invalid("BAD_LINK_TAG", "membership link tag must be empty");
    }
    if !is_club_create(&action.data.base_address)? {
        return invalid(
            "BAD_LINK_BASE",
            "membership link base must be a club create",
        );
    }
    Ok(ValidateCallbackResult::Valid)
}

/// base = member AgentPubKey (== author), target = Club create.
pub fn validate_create_agent_to_clubs(
    action: &TypedAction<CreateLinkData>,
) -> ExternResult<ValidateCallbackResult> {
    if as_agent(&action.data.base_address).as_ref() != Some(action.author()) {
        return invalid("NOT_SELF_JOIN", "membership index base must be the member");
    }
    if !action.data.tag.as_ref().is_empty() {
        return invalid("BAD_LINK_TAG", "membership link tag must be empty");
    }
    if !is_club_create(&action.data.target_address)? {
        return invalid(
            "BAD_LINK_TARGET",
            "membership index target must be a club create",
        );
    }
    Ok(ValidateCallbackResult::Valid)
}

/// Membership/directory links may be deleted only by their creator (leave club).
pub fn validate_delete_club_link(
    original: &TypedAction<CreateLinkData>,
    action: &TypedAction<DeleteLinkData>,
) -> ExternResult<ValidateCallbackResult> {
    check_link_delete_by_creator(original, action)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn club() -> Club {
        Club {
            name: "Leeds Trail Runners".into(),
            description: "Weekly runs".into(),
            location: "Leeds".into(),
            sport: ActivityType::Running,
        }
    }

    fn code(check: FieldCheck) -> &'static str {
        match check {
            Ok(()) => "OK",
            Err((code, _)) => code,
        }
    }

    #[test]
    fn club_fields() {
        assert_eq!(code(check_club(&club())), "OK");
        let mut c = club();
        c.location.clear();
        c.description.clear();
        assert_eq!(code(check_club(&c)), "OK");
        let mut c = club();
        c.name = "  ".into();
        assert_eq!(code(check_club(&c)), "CLUB_NAME_INVALID");
        c.name = "n".repeat(MAX_CLUB_NAME_BYTES + 1);
        assert_eq!(code(check_club(&c)), "CLUB_NAME_INVALID");
        let mut c = club();
        c.description = "d".repeat(MAX_CLUB_DESCRIPTION_BYTES + 1);
        assert_eq!(code(check_club(&c)), "CLUB_DESCRIPTION_TOO_LONG");
        let mut c = club();
        c.location = "l".repeat(MAX_LOCATION_BYTES + 1);
        assert_eq!(code(check_club(&c)), "LOCATION_INVALID");
    }
}
