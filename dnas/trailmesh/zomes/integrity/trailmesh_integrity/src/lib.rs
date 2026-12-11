//! TrailMesh integrity zome: the single source of DHT validation rules.
//!
//! One integrity zome holds every entry and link type so cross-type rules
//! (e.g. "a kudos link must point at a PublicActivity") compare entry types
//! from one `EntryTypes` enum, without cross-zome index lookups.
//!
//! OWNERSHIP
//! - lib.rs (this file: entry/link type enums, dispatcher) and types.rs: lead architect.
//! - activity.rs validation bodies: Agent 2.
//! - profile.rs, social.rs, club.rs validation bodies: Agent 3.
//!
//! DNA-HASH TRIPWIRE: any change in this crate changes the DNA hash and splits
//! the network. Never reorder the enum variants below.

use hdi::prelude::*;

pub mod activity;
pub mod club;
pub mod profile;
pub mod social;
pub mod types;

pub use activity::*;
pub use club::*;
pub use profile::*;
pub use social::*;
pub use types::*;

#[derive(Serialize, Deserialize)]
#[serde(tag = "type")]
#[hdk_entry_types]
#[unit_enum(UnitEntryTypes)]
pub enum EntryTypes {
    PublicActivity(PublicActivity),
    #[entry_type(visibility = "private")]
    PrivateActivity(PrivateActivity),
    AthleteProfile(AthleteProfile),
    #[entry_type(visibility = "private")]
    ProfilePreferences(ProfilePreferences),
    Comment(Comment),
    Club(Club),
}

#[derive(Serialize, Deserialize)]
#[hdk_link_types]
pub enum LinkTypes {
    /// author AgentPubKey -> PublicActivity create. Tag: ActivityIndexTag.
    AgentToPublicActivities,
    /// day-bucket Path hash -> PublicActivity create. Tag: ActivityIndexTag.
    ActivityDayBucket,
    /// author AgentPubKey -> AthleteProfile create.
    AgentToProfile,
    /// profile shard Path hash -> author AgentPubKey.
    ProfileDirectory,
    /// follower AgentPubKey -> followed AgentPubKey (created by the follower).
    FollowerToFollowing,
    /// followed AgentPubKey -> follower AgentPubKey (created by the follower).
    FollowingToFollower,
    /// PublicActivity create -> giver AgentPubKey (created by the giver).
    ActivityToKudos,
    /// PublicActivity create -> Comment create (created by the commenter).
    ActivityToComments,
    /// club shard Path hash -> Club create.
    ClubDirectory,
    /// Club create -> member AgentPubKey (created by the member).
    ClubToMembers,
    /// member AgentPubKey -> Club create (created by the member).
    AgentToClubs,
}

#[hdk_extern]
pub fn genesis_self_check(_data: GenesisSelfCheckData) -> ExternResult<ValidateCallbackResult> {
    Ok(ValidateCallbackResult::Valid)
}

/// Open membrane in this release (documented in docs/SECURITY_MODEL.md).
pub fn validate_agent_joining(
    _agent_pub_key: AgentPubKey,
    _membrane_proof: &Option<MembraneProof>,
) -> ExternResult<ValidateCallbackResult> {
    Ok(ValidateCallbackResult::Valid)
}

fn validate_create(action: &TypedAction<CreateData>, entry: &EntryTypes) -> ExternResult<ValidateCallbackResult> {
    match entry {
        EntryTypes::PublicActivity(e) => activity::validate_create_public_activity(action, e),
        // Private entries never reach network validators with content; the author's
        // own commit is checked by the coordinator with the same field rules.
        EntryTypes::PrivateActivity(e) => activity::validate_activity_summary(&e.summary),
        EntryTypes::AthleteProfile(e) => profile::validate_create_profile(action, e),
        EntryTypes::ProfilePreferences(e) => profile::validate_preferences_fields(e),
        EntryTypes::Comment(e) => social::validate_create_comment(action, e),
        EntryTypes::Club(e) => club::validate_create_club(action, e),
    }
}

fn validate_update(action: &TypedAction<UpdateData>, entry: &EntryTypes) -> ExternResult<ValidateCallbackResult> {
    match entry {
        EntryTypes::PublicActivity(e) => activity::validate_update_public_activity(action, e),
        EntryTypes::PrivateActivity(_) => activity::validate_update_private_activity(action),
        EntryTypes::AthleteProfile(e) => profile::validate_update_profile(action, e),
        EntryTypes::ProfilePreferences(_) => profile::validate_update_preferences(action),
        EntryTypes::Comment(e) => social::validate_update_comment(action, e),
        EntryTypes::Club(e) => club::validate_update_club(action, e),
    }
}

fn validate_update_private(
    unit: UnitEntryTypes,
    action: &TypedAction<UpdateData>,
) -> ExternResult<ValidateCallbackResult> {
    match unit {
        UnitEntryTypes::PrivateActivity => activity::validate_update_private_activity(action),
        UnitEntryTypes::ProfilePreferences => profile::validate_update_preferences(action),
        _ => invalid("UNEXPECTED_PRIVATE_UPDATE", "public entry type presented as private"),
    }
}

/// Map an entry-defining action's `EntryType` back to our unit enum.
fn unit_of(entry_type: &EntryType) -> ExternResult<Option<UnitEntryTypes>> {
    for unit in [
        UnitEntryTypes::PublicActivity,
        UnitEntryTypes::PrivateActivity,
        UnitEntryTypes::AthleteProfile,
        UnitEntryTypes::ProfilePreferences,
        UnitEntryTypes::Comment,
        UnitEntryTypes::Club,
    ] {
        if &EntryType::try_from(unit)? == entry_type {
            return Ok(Some(unit));
        }
    }
    Ok(None)
}

/// Entry type of a Create/Update action, if it is one of ours.
pub fn app_entry_unit(action: &Action) -> ExternResult<Option<UnitEntryTypes>> {
    match action.entry_type() {
        Some(et) => unit_of(et),
        None => Ok(None),
    }
}

/// True when `hash` is the *Create* action of an entry of type `unit`.
/// Uses public action metadata only (`must_get_action`), so it works for
/// private entry types too and never needs private content.
pub fn is_create_of(hash: &ActionHash, unit: UnitEntryTypes) -> ExternResult<bool> {
    let action = must_get_action(hash.clone())?;
    let action = action.action();
    Ok(matches!(action.data, ActionData::Create(_)) && app_entry_unit(action)? == Some(unit))
}

fn validate_delete(action: &TypedAction<DeleteData>) -> ExternResult<ValidateCallbackResult> {
    let original = must_get_action(action.data.deletes_address.clone())?;
    let original = original.action();
    match original.entry_type() {
        // ADR 0004 (carried over from the OpenWeb Studio work): authors may revoke
        // their own capability grants (session signing grants).
        Some(EntryType::CapGrant) => {
            if original.author() == action.author() {
                Ok(ValidateCallbackResult::Valid)
            } else {
                invalid("NOT_AUTHOR", "only the grant author may revoke a capability grant")
            }
        }
        Some(et) => match unit_of(et)? {
            Some(UnitEntryTypes::PublicActivity) | Some(UnitEntryTypes::PrivateActivity) => {
                activity::validate_delete_activity(action, original)
            }
            Some(UnitEntryTypes::AthleteProfile) | Some(UnitEntryTypes::ProfilePreferences) => {
                profile::validate_delete_profile(action, original)
            }
            Some(UnitEntryTypes::Comment) => social::validate_delete_comment(action, original),
            Some(UnitEntryTypes::Club) => club::validate_delete_club(action, original),
            None => invalid("DELETE_FORBIDDEN", "this entry type cannot be deleted"),
        },
        None => invalid("DELETE_FORBIDDEN", "only entries can be deleted"),
    }
}

fn validate_create_link(
    link_type: LinkTypes,
    action: &TypedAction<CreateLinkData>,
) -> ExternResult<ValidateCallbackResult> {
    match link_type {
        LinkTypes::AgentToPublicActivities => activity::validate_create_agent_to_public_activities(action),
        LinkTypes::ActivityDayBucket => activity::validate_create_activity_day_bucket(action),
        LinkTypes::AgentToProfile => profile::validate_create_agent_to_profile(action),
        LinkTypes::ProfileDirectory => profile::validate_create_profile_directory(action),
        LinkTypes::FollowerToFollowing => social::validate_create_follower_to_following(action),
        LinkTypes::FollowingToFollower => social::validate_create_following_to_follower(action),
        LinkTypes::ActivityToKudos => social::validate_create_activity_to_kudos(action),
        LinkTypes::ActivityToComments => social::validate_create_activity_to_comments(action),
        LinkTypes::ClubDirectory => club::validate_create_club_directory(action),
        LinkTypes::ClubToMembers => club::validate_create_club_to_members(action),
        LinkTypes::AgentToClubs => club::validate_create_agent_to_clubs(action),
    }
}

fn validate_delete_link(
    link_type: LinkTypes,
    original: &TypedAction<CreateLinkData>,
    action: &TypedAction<DeleteLinkData>,
) -> ExternResult<ValidateCallbackResult> {
    match link_type {
        LinkTypes::AgentToPublicActivities | LinkTypes::ActivityDayBucket => {
            activity::validate_delete_activity_link(original, action)
        }
        LinkTypes::AgentToProfile | LinkTypes::ProfileDirectory => {
            invalid("PROFILE_LINK_DELETE_FORBIDDEN", "profile index links cannot be deleted")
        }
        LinkTypes::FollowerToFollowing
        | LinkTypes::FollowingToFollower
        | LinkTypes::ActivityToKudos
        | LinkTypes::ActivityToComments => social::validate_delete_social_link(original, action),
        LinkTypes::ClubDirectory | LinkTypes::ClubToMembers | LinkTypes::AgentToClubs => {
            club::validate_delete_club_link(original, action)
        }
    }
}

/// For `OpRecord::DeleteLink`, which carries only the delete action: fetch and
/// type the original create-link action.
fn validate_delete_link_record(action: &TypedAction<DeleteLinkData>) -> ExternResult<ValidateCallbackResult> {
    let original = must_get_action(action.data.link_add_address.clone())?;
    let original = original.action();
    let ActionData::CreateLink(data) = &original.data else {
        return invalid("MALFORMED_LINK_DELETE", "link_add_address is not a CreateLink");
    };
    let Some(link_type) = LinkTypes::from_type(data.zome_index, data.link_type)? else {
        return invalid("UNKNOWN_LINK_TYPE", "link type not defined by this zome");
    };
    let typed = TypedAction {
        header: original.header.clone(),
        data: data.clone(),
    };
    validate_delete_link(link_type, &typed, action)
}

#[hdk_extern]
pub fn validate(op: Op) -> ExternResult<ValidateCallbackResult> {
    match op.flattened::<EntryTypes, LinkTypes>()? {
        FlatOp::CreateEntry(OpEntry::CreateEntry { app_entry, action }) => validate_create(&action, &app_entry),
        FlatOp::CreateEntry(OpEntry::UpdateEntry { app_entry, action }) => validate_update(&action, &app_entry),
        FlatOp::CreateEntry(_) => Ok(ValidateCallbackResult::Valid),
        FlatOp::Update(OpUpdate::Entry { app_entry, action }) => validate_update(&action, &app_entry),
        FlatOp::Update(OpUpdate::PrivateEntry { app_entry_type, action }) => {
            validate_update_private(app_entry_type, &action)
        }
        FlatOp::Update(_) => Ok(ValidateCallbackResult::Valid),
        FlatOp::Delete(OpDelete { action }) => validate_delete(&action),
        FlatOp::Link(OpLink::CreateLink { link_type, action }) => validate_create_link(link_type, &action),
        FlatOp::Link(OpLink::DeleteLink {
            link_type,
            original_action,
            action,
        }) => validate_delete_link(link_type, &original_action, &action),
        FlatOp::CreateRecord(record) => match record {
            OpRecord::CreateEntry { app_entry, action } => validate_create(&action, &app_entry),
            OpRecord::UpdateEntry { app_entry, action } => validate_update(&action, &app_entry),
            // Content of private entries is not available to validators.
            OpRecord::CreatePrivateEntry { .. } => Ok(ValidateCallbackResult::Valid),
            OpRecord::UpdatePrivateEntry { app_entry_type, action } => {
                validate_update_private(app_entry_type, &action)
            }
            OpRecord::DeleteEntry { action } => validate_delete(&action),
            OpRecord::CreateLink { link_type, action } => validate_create_link(link_type, &action),
            OpRecord::DeleteLink { action } => validate_delete_link_record(&action),
            _ => Ok(ValidateCallbackResult::Valid),
        },
        FlatOp::AgentActivity(OpActivity::CreateAgent { agent, action }) => {
            let prev = action
                .prev_action()
                .ok_or_else(|| wasm_error!(WasmErrorInner::Guest("expected a prior action".into())))?
                .clone();
            let previous_action = must_get_action(prev)?;
            match &previous_action.action().data {
                ActionData::AgentValidationPkg(AgentValidationPkgData { membrane_proof, .. }) => {
                    validate_agent_joining(agent, membrane_proof)
                }
                _ => invalid(
                    "BAD_GENESIS",
                    "the action before CreateAgent must be an AgentValidationPkg",
                ),
            }
        }
        FlatOp::AgentActivity(_) => Ok(ValidateCallbackResult::Valid),
    }
}
