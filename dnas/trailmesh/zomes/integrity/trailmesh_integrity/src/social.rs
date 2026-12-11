//! Comments, follows and kudos validation.
//!
//! OWNER: Agent 3 (social) owns the validation function BODIES. Struct
//! definitions are the shared contract (lead architect).

use crate::types::*;
use hdi::prelude::*;

/// A comment authored by the commenter on their own source chain.
#[hdk_entry_helper]
#[derive(Clone, PartialEq)]
pub struct Comment {
    /// Original create action hash of a PublicActivity.
    pub activity_hash: ActionHash,
    pub body: String,
}

pub fn validate_create_comment(
    _action: &TypedAction<CreateData>,
    _entry: &Comment,
) -> ExternResult<ValidateCallbackResult> {
    Ok(ValidateCallbackResult::Valid)
}

/// Comments are immutable in this release.
pub fn validate_update_comment(
    _action: &TypedAction<UpdateData>,
    _entry: &Comment,
) -> ExternResult<ValidateCallbackResult> {
    invalid("COMMENT_UPDATE_FORBIDDEN", "comments cannot be edited")
}

/// Only the comment's author may delete it.
pub fn validate_delete_comment(
    _action: &TypedAction<DeleteData>,
    _original: &Action,
) -> ExternResult<ValidateCallbackResult> {
    Ok(ValidateCallbackResult::Valid)
}

/// base = follower (== author), target = followed AgentPubKey (!= author).
pub fn validate_create_follower_to_following(
    _action: &TypedAction<CreateLinkData>,
) -> ExternResult<ValidateCallbackResult> {
    Ok(ValidateCallbackResult::Valid)
}

/// base = followed AgentPubKey (!= author), target = follower (== author).
pub fn validate_create_following_to_follower(
    _action: &TypedAction<CreateLinkData>,
) -> ExternResult<ValidateCallbackResult> {
    Ok(ValidateCallbackResult::Valid)
}

/// base = PublicActivity create, target = giver AgentPubKey (== author), empty tag.
pub fn validate_create_activity_to_kudos(
    _action: &TypedAction<CreateLinkData>,
) -> ExternResult<ValidateCallbackResult> {
    Ok(ValidateCallbackResult::Valid)
}

/// base = PublicActivity create, target = Comment create by the same author whose
/// `activity_hash` == base.
pub fn validate_create_activity_to_comments(
    _action: &TypedAction<CreateLinkData>,
) -> ExternResult<ValidateCallbackResult> {
    Ok(ValidateCallbackResult::Valid)
}

/// Social links (follows, kudos, comment index) may be deleted only by their creator.
pub fn validate_delete_social_link(
    _original: &TypedAction<CreateLinkData>,
    _action: &TypedAction<DeleteLinkData>,
) -> ExternResult<ValidateCallbackResult> {
    Ok(ValidateCallbackResult::Valid)
}
