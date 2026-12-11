//! `clubs` coordinator (Agent 3): public clubs, self-service membership and the
//! club feed (members' PUBLIC activities only).
//!
//! Membership is two links authored by the member (`ClubToMembers`,
//! `AgentToClubs`); integrity validation allows self-join only and lets only the
//! link creator delete them. `member_count` / `is_member` are derived from live
//! links whose creator is the member, never stored. Clubs are public metadata;
//! private clubs are not implemented (see docs/agent-plans/agent3-social.md).

use hdk::prelude::*;
use std::collections::HashSet;
use trailmesh_api::{ActivityRecord, ClubFeedInput, ClubRecord, ListClubsInput, UpdateClubInput};
use trailmesh_integrity::{
    club_shard_for, club_shard_path, validate_club_fields, Club, EntryTypes, LinkTypes,
    UnitEntryTypes, CLUB_SHARDS,
};

#[path = "../../profiles/src/shared.rs"]
mod shared;
use shared::*;

const ZOME: &str = "clubs";
const MAX_LIST_LIMIT: u32 = 200;
const MAX_FEED_LIMIT: u32 = 100;
/// Upper bound on members scanned by `get_club_feed` (earliest joins first).
const MAX_FEED_MEMBERS: usize = 100;
/// Upper bound on clubs returned by `list_my_clubs`.
const MAX_MY_CLUBS: usize = 200;

#[hdk_extern]
pub fn init() -> ExternResult<InitCallbackResult> {
    Ok(InitCallbackResult::Pass)
}

#[hdk_extern(infallible)]
pub fn post_commit(committed_actions: Vec<SignedActionHashed>) {
    signal_local_changes(ZOME, committed_actions);
}

fn normalise(club: Club) -> Club {
    Club {
        name: club.name.trim().to_string(),
        description: club.description.trim().to_string(),
        location: club.location.trim().to_string(),
        sport: club.sport,
    }
}

/// Distinct live members, earliest join first. Only links whose creator is the
/// member count (validation enforces it; the read stays defensive).
fn members_of(club: &ActionHash) -> ExternResult<Vec<AgentPubKey>> {
    let query = LinkQuery::try_new(club.clone(), LinkTypes::ClubToMembers)?;
    let links = dedupe_links(get_links(query, GetStrategy::Network)?);
    let mut seen = HashSet::new();
    Ok(links
        .into_iter()
        .filter_map(|l| {
            let member = l.target.into_agent_pub_key()?;
            (member == l.author).then_some(member)
        })
        .filter(|m| seen.insert(m.clone()))
        .collect())
}

fn club_record(original: &ActionHash, me: &AgentPubKey) -> ExternResult<Option<ClubRecord>> {
    let Some(resolved) = resolve(original, UnitEntryTypes::Club, GetOptions::network())? else {
        return Ok(None);
    };
    let club: Club = entry_of(&resolved.latest)?;
    let members = members_of(original)?;
    Ok(Some(ClubRecord {
        meta: resolved.meta,
        club,
        member_count: members.len() as u32,
        is_member: members.contains(me),
    }))
}

fn require_club(original: &ActionHash, me: &AgentPubKey) -> ExternResult<ClubRecord> {
    club_record(original, me)?.ok_or_else(|| err("NOT_FOUND", "club not found"))
}

/// The caller's own membership link hashes for `club` (both directions).
fn my_membership_links(
    club: &ActionHash,
    me: &AgentPubKey,
) -> ExternResult<(Vec<ActionHash>, Vec<ActionHash>)> {
    let me_any: AnyLinkableHash = me.clone().into();
    let club_any: AnyLinkableHash = club.clone().into();
    let to_members = LinkQuery::try_new(club.clone(), LinkTypes::ClubToMembers)?.author(me.clone());
    let to_clubs = LinkQuery::try_new(me.clone(), LinkTypes::AgentToClubs)?.author(me.clone());
    let member_links = get_links(to_members, GetStrategy::Network)?
        .into_iter()
        .filter(|l| l.target == me_any)
        .map(|l| l.create_link_hash)
        .collect();
    let club_links = get_links(to_clubs, GetStrategy::Network)?
        .into_iter()
        .filter(|l| l.target == club_any)
        .map(|l| l.create_link_hash)
        .collect();
    Ok((member_links, club_links))
}

fn ensure_membership(club: &ActionHash, me: &AgentPubKey) -> ExternResult<()> {
    let (member_links, club_links) = my_membership_links(club, me)?;
    if member_links.is_empty() {
        create_link(club.clone(), me.clone(), LinkTypes::ClubToMembers, ())?;
    }
    if club_links.is_empty() {
        create_link(me.clone(), club.clone(), LinkTypes::AgentToClubs, ())?;
    }
    Ok(())
}

/// Creates the club; the creator auto-joins. Links: `ClubDirectory` (shard of
/// the club hash), `ClubToMembers`, `AgentToClubs`.
#[hdk_extern]
pub fn create_club(club: Club) -> ExternResult<ClubRecord> {
    let club = normalise(club);
    require_valid(validate_club_fields(&club))?;
    let me = me()?;
    let club_hash = create_entry(&EntryTypes::Club(club))?;
    let shard = club_shard_path(club_shard_for(&club_hash)).path_entry_hash()?;
    create_link(shard, club_hash.clone(), LinkTypes::ClubDirectory, ())?;
    ensure_membership(&club_hash, &me)?;
    require_club(&club_hash, &me)
}

/// Creator only; `previous_action_hash` must be the resolved latest version.
#[hdk_extern]
pub fn update_club(input: UpdateClubInput) -> ExternResult<ClubRecord> {
    let me = me()?;
    let club = normalise(input.club);
    require_valid(validate_club_fields(&club))?;
    let Some(current) = resolve(
        &input.original_action_hash,
        UnitEntryTypes::Club,
        GetOptions::network(),
    )?
    else {
        return Err(err("NOT_FOUND", "club not found"));
    };
    if current.meta.author != me {
        return Err(err("NOT_AUTHOR", "only the club creator may update it"));
    }
    if current.meta.action_hash != input.previous_action_hash {
        return Err(err("STALE_UPDATE", "the club changed since it was loaded"));
    }
    update_entry(input.original_action_hash.clone(), &club)?;
    require_club(&input.original_action_hash, &me)
}

#[hdk_extern]
pub fn get_club(club_hash: ActionHash) -> ExternResult<Option<ClubRecord>> {
    club_record(&club_hash, &me()?)
}

/// Walks the 16 club shards; newest clubs first; at most `limit` (1..=200).
#[hdk_extern]
pub fn list_clubs(input: ListClubsInput) -> ExternResult<Vec<ClubRecord>> {
    let limit = check_limit(input.limit, MAX_LIST_LIMIT)?;
    let me = me()?;
    let mut links = Vec::new();
    for shard in 0..CLUB_SHARDS {
        let base = club_shard_path(shard).path_entry_hash()?;
        links.extend(get_links(
            LinkQuery::try_new(base, LinkTypes::ClubDirectory)?,
            GetStrategy::Network,
        )?);
    }
    sort_links_oldest_first(&mut links);
    links.reverse();
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for link in links {
        if out.len() >= limit {
            break;
        }
        let Some(club_hash) = link.target.into_action_hash() else {
            continue;
        };
        if !seen.insert(club_hash.clone()) {
            continue;
        }
        if let Some(record) = club_record(&club_hash, &me)? {
            // Directory links are only valid from the club creator.
            if record.meta.author == link.author {
                out.push(record);
            }
        }
    }
    Ok(out)
}

/// Self only, idempotent. The club must exist and not be deleted.
#[hdk_extern]
pub fn join_club(club_hash: ActionHash) -> ExternResult<ClubRecord> {
    let me = me()?;
    require_club(&club_hash, &me)?;
    ensure_membership(&club_hash, &me)?;
    require_club(&club_hash, &me)
}

/// Self only, idempotent: deletes all of the caller's own membership links.
/// Returns `TM_ERR:NOT_FOUND` (after leaving) if the club itself is deleted.
#[hdk_extern]
pub fn leave_club(club_hash: ActionHash) -> ExternResult<ClubRecord> {
    let me = me()?;
    let (member_links, club_links) = my_membership_links(&club_hash, &me)?;
    for hash in member_links.into_iter().chain(club_links) {
        delete_link(hash, GetOptions::network())?;
    }
    require_club(&club_hash, &me)
}

#[hdk_extern]
pub fn list_club_members(club_hash: ActionHash) -> ExternResult<Vec<AgentPubKey>> {
    members_of(&club_hash)
}

/// Live clubs the caller belongs to (earliest join first, at most 200).
#[hdk_extern]
pub fn list_my_clubs() -> ExternResult<Vec<ClubRecord>> {
    let me = me()?;
    let query = LinkQuery::try_new(me.clone(), LinkTypes::AgentToClubs)?.author(me.clone());
    let links = dedupe_links(get_links(query, GetStrategy::Network)?);
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for link in links {
        if out.len() >= MAX_MY_CLUBS {
            break;
        }
        let Some(club_hash) = link.target.into_action_hash() else {
            continue;
        };
        if !seen.insert(club_hash.clone()) {
            continue;
        }
        if let Some(record) = club_record(&club_hash, &me)? {
            if record.is_member {
                out.push(record);
            }
        }
    }
    Ok(out)
}

/// Members' PUBLIC activities only (up to `MAX_FEED_MEMBERS` members, earliest
/// joins first), via local cross-zome calls to
/// `activities.list_activities_by_author`; newest first, at most `limit` (1..=100).
/// Club-restricted activities are not shared in v1 (they fail closed as private).
#[hdk_extern]
pub fn get_club_feed(input: ClubFeedInput) -> ExternResult<Vec<ActivityRecord>> {
    let limit = check_limit(input.limit, MAX_FEED_LIMIT)?;
    let me = me()?;
    require_club(&input.club_hash, &me)?;
    let members: Vec<AgentPubKey> = members_of(&input.club_hash)?
        .into_iter()
        .take(MAX_FEED_MEMBERS)
        .collect();
    public_activities_of(&members, None, limit)
}
