//! `profiles` coordinator (Agent 3): public athlete profiles + private preferences.
//!
//! Identity rules (API contract §5): a profile's identity is its original Create;
//! updates always reference it; the latest version is the greatest
//! (action timestamp, action hash bytes). One profile per agent is a coordinator
//! rule: the caller's own profile is found on its source chain (earliest Create),
//! other agents' profiles through the earliest `AgentToProfile` link they authored.
//! `ProfilePreferences` is a PRIVATE entry, read only from the caller's own chain
//! and validated here because network validators never see its content.

use hdk::prelude::*;
use trailmesh_api::{GetProfileInput, ListProfilesInput, ProfileRecord, UpsertProfileInput};
use trailmesh_integrity::{
    profile_shard_for, profile_shard_path, validate_preferences_fields, validate_profile_fields,
    AthleteProfile, EntryTypes, LinkTypes, ProfilePreferences, UnitEntryTypes, PROFILE_SHARDS,
};

mod shared;
use shared::*;

const ZOME: &str = "profiles";
const MAX_LIST_LIMIT: u32 = 200;
const MAX_BATCH: usize = 100;

#[hdk_extern]
pub fn init() -> ExternResult<InitCallbackResult> {
    Ok(InitCallbackResult::Pass)
}

#[hdk_extern(infallible)]
pub fn post_commit(committed_actions: Vec<SignedActionHashed>) {
    signal_local_changes(ZOME, committed_actions);
}

/// Trim free text so validation limits apply to what is stored; empty optional
/// fields become `None`.
fn normalise(profile: AthleteProfile) -> AthleteProfile {
    let opt = |v: Option<String>| v.map(|s| s.trim().to_string()).filter(|s| !s.is_empty());
    AthleteProfile {
        display_name: profile.display_name.trim().to_string(),
        bio: profile.bio.trim().to_string(),
        location: opt(profile.location),
        avatar_url: opt(profile.avatar_url),
        favourite_sports: profile.favourite_sports,
    }
}

/// The caller's own profile (with private preferences) from its source chain.
fn own_profile_record() -> ExternResult<Option<ProfileRecord>> {
    let Some(resolved) = resolve_own_chain(UnitEntryTypes::AthleteProfile)? else {
        return Ok(None);
    };
    let profile: AthleteProfile = entry_of(&resolved.latest)?;
    let preferences = match resolve_own_chain(UnitEntryTypes::ProfilePreferences)? {
        Some(p) => Some(entry_of::<ProfilePreferences>(&p.latest)?),
        None => None,
    };
    Ok(Some(ProfileRecord {
        meta: resolved.meta,
        profile,
        preferences,
    }))
}

/// Another agent's public profile via the earliest `AgentToProfile` link that
/// agent authored (deterministic if a second profile ever appears).
fn public_profile_record(
    agent: &AgentPubKey,
    strategy: trailmesh_api::GetStrategy,
) -> ExternResult<Option<ProfileRecord>> {
    let query = LinkQuery::try_new(agent.clone(), LinkTypes::AgentToProfile)?.author(agent.clone());
    let mut links = get_links(query, link_strategy(strategy))?;
    sort_links_oldest_first(&mut links);
    let Some(original) = links.into_iter().find_map(|l| l.target.into_action_hash()) else {
        return Ok(None);
    };
    let Some(resolved) = resolve(
        &original,
        UnitEntryTypes::AthleteProfile,
        get_options(strategy),
    )?
    else {
        return Ok(None);
    };
    if &resolved.meta.author != agent {
        return Ok(None);
    }
    let profile: AthleteProfile = entry_of(&resolved.latest)?;
    Ok(Some(ProfileRecord {
        meta: resolved.meta,
        profile,
        preferences: None,
    }))
}

fn profile_record_for(
    agent: &AgentPubKey,
    me: &AgentPubKey,
    strategy: trailmesh_api::GetStrategy,
) -> ExternResult<Option<ProfileRecord>> {
    if agent == me {
        own_profile_record()
    } else {
        public_profile_record(agent, strategy)
    }
}

#[hdk_extern]
pub fn get_my_profile() -> ExternResult<Option<ProfileRecord>> {
    own_profile_record()
}

/// Create or update the caller's profile and private preferences. Links
/// (`AgentToProfile`, `ProfileDirectory`) are created on first creation only.
/// Unchanged entries are not rewritten (idempotent).
#[hdk_extern]
pub fn upsert_profile(input: UpsertProfileInput) -> ExternResult<ProfileRecord> {
    let profile = normalise(input.profile);
    let preferences = input.preferences;
    require_valid(validate_profile_fields(&profile))?;
    require_valid(validate_preferences_fields(&preferences))?;
    let me = me()?;

    match resolve_own_chain(UnitEntryTypes::AthleteProfile)? {
        Some(existing) => {
            let current: AthleteProfile = entry_of(&existing.latest)?;
            if current != profile {
                update_entry(existing.meta.original_action_hash, &profile)?;
            }
        }
        None => {
            let created = create_entry(&EntryTypes::AthleteProfile(profile))?;
            create_link(me.clone(), created, LinkTypes::AgentToProfile, ())?;
            let shard = profile_shard_path(profile_shard_for(&me)).path_entry_hash()?;
            create_link(shard, me.clone(), LinkTypes::ProfileDirectory, ())?;
        }
    }

    match resolve_own_chain(UnitEntryTypes::ProfilePreferences)? {
        Some(existing) => {
            let current: ProfilePreferences = entry_of(&existing.latest)?;
            if current != preferences {
                update_entry(existing.meta.original_action_hash, &preferences)?;
            }
        }
        None => {
            create_entry(&EntryTypes::ProfilePreferences(preferences))?;
        }
    }

    own_profile_record()?.ok_or_else(|| err("INTERNAL", "profile not readable after write"))
}

/// `preferences` is only returned when `agent` is the caller.
#[hdk_extern]
pub fn get_profile(input: GetProfileInput) -> ExternResult<Option<ProfileRecord>> {
    profile_record_for(&input.agent, &me()?, input.strategy)
}

/// Up to 100 agents; missing profiles are omitted; duplicates are ignored.
#[hdk_extern]
pub fn get_profiles(agents: Vec<AgentPubKey>) -> ExternResult<Vec<ProfileRecord>> {
    check_batch(&agents, MAX_BATCH)?;
    let me = me()?;
    let mut seen = std::collections::HashSet::new();
    let mut out = Vec::new();
    for agent in agents {
        if !seen.insert(agent.clone()) {
            continue;
        }
        if let Some(record) = profile_record_for(&agent, &me, trailmesh_api::GetStrategy::Network)?
        {
            out.push(record);
        }
    }
    Ok(out)
}

/// Walks the 16 profile shards; newest directory entries first; one record per
/// agent; at most `limit` (1..=200).
#[hdk_extern]
pub fn list_profiles(input: ListProfilesInput) -> ExternResult<Vec<ProfileRecord>> {
    let limit = check_limit(input.limit, MAX_LIST_LIMIT)?;
    let me = me()?;
    let mut links = Vec::new();
    for shard in 0..PROFILE_SHARDS {
        let base = profile_shard_path(shard).path_entry_hash()?;
        let query = LinkQuery::try_new(base, LinkTypes::ProfileDirectory)?;
        links.extend(
            get_links(query, GetStrategy::Network)?
                .into_iter()
                // Validation guarantees target == author; keep the read defensive.
                .filter(|l| l.target.clone().into_agent_pub_key().as_ref() == Some(&l.author)),
        );
    }
    sort_links_oldest_first(&mut links);
    links.reverse();
    let mut seen = std::collections::HashSet::new();
    let mut out = Vec::new();
    for link in links {
        if out.len() >= limit {
            break;
        }
        if !seen.insert(link.author.clone()) {
            continue;
        }
        if let Some(record) =
            profile_record_for(&link.author, &me, trailmesh_api::GetStrategy::Network)?
        {
            out.push(record);
        }
    }
    Ok(out)
}
