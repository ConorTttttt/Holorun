//! TEST-ONLY probe coordinator (see Cargo.toml). Raw writes, no coordinator checks.
use hdk::prelude::*;
use trailmesh_integrity::{Comment, EntryTypes, LinkTypes, PrivateActivity, PublicActivity};

#[derive(Serialize, Deserialize, Debug)]
pub struct RawUpdatePublicInput {
    pub original_action_hash: ActionHash,
    pub entry: PublicActivity,
}

#[derive(Serialize, Deserialize, Debug)]
pub struct RawUpdatePrivateInput {
    pub original_action_hash: ActionHash,
    pub entry: PrivateActivity,
}

#[derive(Serialize, Deserialize, Debug)]
pub struct RawLinkInput {
    pub base: AnyLinkableHash,
    pub target: AnyLinkableHash,
    /// Variant name of `trailmesh_integrity::LinkTypes`.
    pub link_type: String,
    pub tag: Vec<u8>,
}

fn link_type(name: &str) -> ExternResult<LinkTypes> {
    Ok(match name {
        "AgentToPublicActivities" => LinkTypes::AgentToPublicActivities,
        "ActivityDayBucket" => LinkTypes::ActivityDayBucket,
        "AgentToProfile" => LinkTypes::AgentToProfile,
        "ProfileDirectory" => LinkTypes::ProfileDirectory,
        "FollowerToFollowing" => LinkTypes::FollowerToFollowing,
        "FollowingToFollower" => LinkTypes::FollowingToFollower,
        "ActivityToKudos" => LinkTypes::ActivityToKudos,
        "ActivityToComments" => LinkTypes::ActivityToComments,
        "ClubDirectory" => LinkTypes::ClubDirectory,
        "ClubToMembers" => LinkTypes::ClubToMembers,
        "AgentToClubs" => LinkTypes::AgentToClubs,
        _ => {
            return Err(wasm_error!(WasmErrorInner::Guest(
                "unknown link type".into()
            )))
        }
    })
}

#[hdk_extern]
pub fn raw_create_public_activity(entry: PublicActivity) -> ExternResult<ActionHash> {
    create_entry(&EntryTypes::PublicActivity(entry))
}

#[hdk_extern]
pub fn raw_update_public_activity(input: RawUpdatePublicInput) -> ExternResult<ActionHash> {
    update_entry(
        input.original_action_hash,
        &EntryTypes::PublicActivity(input.entry),
    )
}

#[hdk_extern]
pub fn raw_update_private_activity(input: RawUpdatePrivateInput) -> ExternResult<ActionHash> {
    update_entry(
        input.original_action_hash,
        &EntryTypes::PrivateActivity(input.entry),
    )
}

#[hdk_extern]
pub fn raw_delete(action_hash: ActionHash) -> ExternResult<ActionHash> {
    delete_entry(action_hash)
}

#[hdk_extern]
pub fn raw_create_comment(entry: Comment) -> ExternResult<ActionHash> {
    create_entry(&EntryTypes::Comment(entry))
}

#[hdk_extern]
pub fn raw_create_link(input: RawLinkInput) -> ExternResult<ActionHash> {
    create_link(
        input.base,
        input.target,
        link_type(&input.link_type)?,
        LinkTag::new(input.tag),
    )
}

#[hdk_extern]
pub fn raw_delete_link(create_link_hash: ActionHash) -> ExternResult<ActionHash> {
    delete_link(create_link_hash, GetOptions::network())
}

/// Raw `get` of any action hash from this agent's point of view: returns the
/// serialized entry bytes if the conductor can see the entry content.
#[hdk_extern]
pub fn raw_get_entry_bytes(action_hash: ActionHash) -> ExternResult<Option<Vec<u8>>> {
    let Some(record) = get(action_hash, GetOptions::network())? else {
        return Ok(None);
    };
    Ok(match record.entry() {
        RecordEntry::Present(Entry::App(bytes)) => Some(bytes.0.bytes().clone()),
        _ => None,
    })
}

/// Whether `get` finds the action at all (public metadata) for this agent.
#[hdk_extern]
pub fn raw_action_visible(action_hash: ActionHash) -> ExternResult<bool> {
    Ok(get(action_hash, GetOptions::network())?.is_some())
}

#[derive(Serialize, Deserialize, Debug)]
pub struct RawGetLinksInput {
    pub base: AnyLinkableHash,
    /// Variant name of `trailmesh_integrity::LinkTypes`.
    pub link_type: String,
}

/// Live (not deleted) links of one type from `base`, fetched from the network.
#[hdk_extern]
pub fn raw_get_links(input: RawGetLinksInput) -> ExternResult<Vec<Link>> {
    let filter = link_type(&input.link_type)?.try_into_filter()?;
    get_links(LinkQuery::new(input.base, filter), GetStrategy::Network)
}

/// Live `ActivityDayBucket` links of the day containing `started_at`.
#[hdk_extern]
pub fn raw_day_bucket_links(started_at: Timestamp) -> ExternResult<Vec<Link>> {
    let base = trailmesh_integrity::activity_day_bucket_hash(started_at)?;
    let filter = LinkTypes::ActivityDayBucket.try_into_filter()?;
    get_links(LinkQuery::new(base, filter), GetStrategy::Network)
}
