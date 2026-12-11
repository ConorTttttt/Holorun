//! Comments, follows and kudos validation.
//!
//! OWNER: Agent 3 (social) owns the validation function BODIES. Struct
//! definitions are the shared contract (lead architect).
//!
//! Where social links live: every follow, kudos and comment-index link is a
//! `CreateLink` action on the *actor's own* source chain (the follower, the
//! kudos giver, the commenter). Following someone never writes to the followed
//! athlete's chain. The DHT stores each link at the authority for its *base*
//! hash: `FollowingToFollower` (base = followed agent) is therefore held by the
//! peers responsible for the followed agent's key, and kudos/comment links by
//! the peers responsible for the activity's action hash. Those authorities only
//! accept links that pass the rules below, which derive ownership from the
//! signing author, never from caller-supplied fields.

use crate::profile::{
    as_action, as_agent, check_delete_of_own_create, check_link_delete_by_creator, field_result,
    is_create_of_by, FieldCheck,
};
use crate::types::*;
use crate::UnitEntryTypes;
use hdi::prelude::*;

/// A comment authored by the commenter on their own source chain.
#[hdk_entry_helper]
#[derive(Clone, PartialEq)]
pub struct Comment {
    /// Original create action hash of a PublicActivity.
    pub activity_hash: ActionHash,
    pub body: String,
}

pub(crate) fn check_comment_body(body: &str) -> FieldCheck {
    // Multi-line text is allowed; bounded in bytes (raw and trimmed).
    if body.trim().is_empty() || body.len() > MAX_COMMENT_BYTES {
        return Err((
            "COMMENT_BODY_INVALID",
            "comment must be 1-2000 bytes after trimming",
        ));
    }
    Ok(())
}

/// The comment must reference the Create of a PublicActivity. Private
/// activities are separate private entry types, so commenting on them is
/// impossible by construction (only action metadata is ever consulted).
pub fn validate_create_comment(
    _action: &TypedAction<CreateData>,
    entry: &Comment,
) -> ExternResult<ValidateCallbackResult> {
    let fields = field_result(check_comment_body(&entry.body))?;
    if fields != ValidateCallbackResult::Valid {
        return Ok(fields);
    }
    if !crate::is_create_of(&entry.activity_hash, UnitEntryTypes::PublicActivity)? {
        return invalid(
            "COMMENT_TARGET_NOT_PUBLIC",
            "comments may only reference a public activity create",
        );
    }
    Ok(ValidateCallbackResult::Valid)
}

/// Comments are immutable in this release.
pub fn validate_update_comment(
    _action: &TypedAction<UpdateData>,
    _entry: &Comment,
) -> ExternResult<ValidateCallbackResult> {
    invalid("COMMENT_UPDATE_FORBIDDEN", "comments cannot be edited")
}

/// Only the comment's author may delete it. Known limitation: the activity's
/// author cannot moderate (delete) other people's comments in this release.
pub fn validate_delete_comment(
    action: &TypedAction<DeleteData>,
    original: &Action,
) -> ExternResult<ValidateCallbackResult> {
    check_delete_of_own_create(action, original)
}

fn require_empty_tag(
    action: &TypedAction<CreateLinkData>,
) -> Option<ExternResult<ValidateCallbackResult>> {
    if action.data.tag.as_ref().is_empty() {
        None
    } else {
        Some(invalid(
            "BAD_LINK_TAG",
            "this link type requires an empty tag",
        ))
    }
}

/// base = follower (== author), target = followed AgentPubKey (!= author).
pub fn validate_create_follower_to_following(
    action: &TypedAction<CreateLinkData>,
) -> ExternResult<ValidateCallbackResult> {
    let author = action.author();
    if as_agent(&action.data.base_address).as_ref() != Some(author) {
        return invalid("BAD_LINK_BASE", "follow link base must be the follower");
    }
    match as_agent(&action.data.target_address) {
        Some(target) if &target != author => {}
        Some(_) => return invalid("SELF_FOLLOW", "agents cannot follow themselves"),
        None => return invalid("BAD_LINK_TARGET", "follow link target must be an agent"),
    }
    require_empty_tag(action).unwrap_or(Ok(ValidateCallbackResult::Valid))
}

/// base = followed AgentPubKey (!= author), target = follower (== author).
pub fn validate_create_following_to_follower(
    action: &TypedAction<CreateLinkData>,
) -> ExternResult<ValidateCallbackResult> {
    let author = action.author();
    if as_agent(&action.data.target_address).as_ref() != Some(author) {
        return invalid(
            "BAD_LINK_TARGET",
            "follower link target must be the follower",
        );
    }
    match as_agent(&action.data.base_address) {
        Some(base) if &base != author => {}
        Some(_) => return invalid("SELF_FOLLOW", "agents cannot follow themselves"),
        None => return invalid("BAD_LINK_BASE", "follower link base must be an agent"),
    }
    require_empty_tag(action).unwrap_or(Ok(ValidateCallbackResult::Valid))
}

/// base = PublicActivity create, target = giver AgentPubKey (== author), empty tag.
pub fn validate_create_activity_to_kudos(
    action: &TypedAction<CreateLinkData>,
) -> ExternResult<ValidateCallbackResult> {
    if as_agent(&action.data.target_address).as_ref() != Some(action.author()) {
        return invalid("BAD_LINK_TARGET", "kudos link target must be the giver");
    }
    if let Some(bad) = require_empty_tag(action) {
        return bad;
    }
    let Some(base) = as_action(&action.data.base_address) else {
        return invalid("BAD_LINK_BASE", "kudos link base must be an action hash");
    };
    if !crate::is_create_of(&base, UnitEntryTypes::PublicActivity)? {
        return invalid(
            "BAD_LINK_BASE",
            "kudos may only be given to a public activity",
        );
    }
    Ok(ValidateCallbackResult::Valid)
}

/// base = PublicActivity create, target = Comment create by the same author whose
/// `activity_hash` == base.
pub fn validate_create_activity_to_comments(
    action: &TypedAction<CreateLinkData>,
) -> ExternResult<ValidateCallbackResult> {
    if let Some(bad) = require_empty_tag(action) {
        return bad;
    }
    let Some(base) = as_action(&action.data.base_address) else {
        return invalid("BAD_LINK_BASE", "comment link base must be an action hash");
    };
    let Some(target) = as_action(&action.data.target_address) else {
        return invalid(
            "BAD_LINK_TARGET",
            "comment link target must be an action hash",
        );
    };
    if !crate::is_create_of(&base, UnitEntryTypes::PublicActivity)? {
        return invalid(
            "BAD_LINK_BASE",
            "comment links must be based on a public activity",
        );
    }
    if !is_create_of_by(&target, UnitEntryTypes::Comment, action.author())? {
        return invalid(
            "BAD_LINK_TARGET",
            "comment link target must be a comment create by the link author",
        );
    }
    // Comment is a PUBLIC entry, so its content is available to validators.
    let target_action = must_get_action(target)?;
    let Some(entry_hash) = target_action.action().entry_hash() else {
        return invalid("BAD_LINK_TARGET", "comment link target has no entry");
    };
    let comment = Comment::try_from(must_get_entry(entry_hash.clone())?)?;
    if comment.activity_hash != base {
        return invalid(
            "COMMENT_ACTIVITY_MISMATCH",
            "comment link base must be the activity the comment references",
        );
    }
    Ok(ValidateCallbackResult::Valid)
}

/// Social links (follows, kudos, comment index) may be deleted only by their creator.
pub fn validate_delete_social_link(
    original: &TypedAction<CreateLinkData>,
    action: &TypedAction<DeleteLinkData>,
) -> ExternResult<ValidateCallbackResult> {
    check_link_delete_by_creator(original, action)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn code(check: FieldCheck) -> &'static str {
        match check {
            Ok(()) => "OK",
            Err((code, _)) => code,
        }
    }

    #[test]
    fn comment_body_bounds() {
        assert_eq!(code(check_comment_body("Nice ride!")), "OK");
        assert_eq!(code(check_comment_body("line one\nline two")), "OK");
        assert_eq!(code(check_comment_body("")), "COMMENT_BODY_INVALID");
        assert_eq!(code(check_comment_body(" \n\t ")), "COMMENT_BODY_INVALID");
        assert_eq!(
            code(check_comment_body(&"x".repeat(MAX_COMMENT_BYTES))),
            "OK"
        );
        assert_eq!(
            code(check_comment_body(&"x".repeat(MAX_COMMENT_BYTES + 1))),
            "COMMENT_BODY_INVALID"
        );
    }
}
