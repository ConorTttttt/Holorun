//! `social` coordinator (Agent 3): follows, kudos, comments, following feed.
//!
//! Where data lives: every follow, kudos and comment-index link is a CreateLink
//! on the *actor's own* source chain (follower, giver, commenter). Following an
//! athlete never writes to their chain. The DHT stores each link at the
//! authority for its base hash, so `FollowingToFollower` (base = followed agent)
//! is held by the peers responsible for the followed agent's key, and kudos /
//! comment links by the peers responsible for the activity's action hash.
//! Integrity validation enforces that each link's creator is the actor, and the
//! reads below still only count links whose creator is the actor and dedupe by
//! (creator, target), so repeated calls never inflate counts.
//!
//! Known limitation: comments are moderated only by their authors. The
//! activity's author cannot edit or delete other people's comments in v1.

use hdk::prelude::*;
use std::collections::HashSet;
use trailmesh_api::{
    ActivityRecord, AddCommentInput, CommentRecord, FeedInput, KudosInfo, SocialSummary,
};
use trailmesh_integrity::{Comment, EntryTypes, LinkTypes, UnitEntryTypes, MAX_COMMENT_BYTES};

#[path = "../../profiles/src/shared.rs"]
mod shared;
use shared::*;

const ZOME: &str = "social";
const MAX_SUMMARY_BATCH: usize = 100;
const MAX_FEED_LIMIT: u32 = 100;
/// Upper bound on followed agents scanned by `get_following_feed` (earliest
/// follows first, deterministic). Each scanned agent costs one local
/// cross-zome call plus one DHT link read.
const MAX_FEED_FOLLOWED: usize = 200;
/// Upper bound on comment links examined per activity (oldest first).
const MAX_COMMENTS_SCANNED: usize = 500;

#[hdk_extern]
pub fn init() -> ExternResult<InitCallbackResult> {
    Ok(InitCallbackResult::Pass)
}

#[hdk_extern(infallible)]
pub fn post_commit(committed_actions: Vec<SignedActionHashed>) {
    signal_local_changes(ZOME, committed_actions);
}

fn links_by(
    base: impl Into<AnyLinkableHash>,
    link_type: LinkTypes,
    author: &AgentPubKey,
) -> ExternResult<Vec<Link>> {
    let query = LinkQuery::try_new(base, link_type)?.author(author.clone());
    get_links(query, GetStrategy::Network)
}

fn links_at(base: impl Into<AnyLinkableHash>, link_type: LinkTypes) -> ExternResult<Vec<Link>> {
    let query = LinkQuery::try_new(base, link_type)?;
    get_links(query, GetStrategy::Network)
}

fn targets(links: &[Link], target: &AnyLinkableHash) -> Vec<ActionHash> {
    links
        .iter()
        .filter(|l| &l.target == target)
        .map(|l| l.create_link_hash.clone())
        .collect()
}

fn delete_links(hashes: Vec<ActionHash>) -> ExternResult<()> {
    for hash in hashes {
        delete_link(hash, GetOptions::network())?;
    }
    Ok(())
}

// ----------------------------------------------------------------- follows ---

/// Idempotent. Writes two links on the caller's chain only.
#[hdk_extern]
pub fn follow(target: AgentPubKey) -> ExternResult<()> {
    let me = me()?;
    if target == me {
        return Err(err("SELF_FOLLOW", "agents cannot follow themselves"));
    }
    let target_any: AnyLinkableHash = target.clone().into();
    let me_any: AnyLinkableHash = me.clone().into();
    if targets(
        &links_by(me.clone(), LinkTypes::FollowerToFollowing, &me)?,
        &target_any,
    )
    .is_empty()
    {
        create_link(
            me.clone(),
            target.clone(),
            LinkTypes::FollowerToFollowing,
            (),
        )?;
    }
    if targets(
        &links_by(target.clone(), LinkTypes::FollowingToFollower, &me)?,
        &me_any,
    )
    .is_empty()
    {
        create_link(target, me, LinkTypes::FollowingToFollower, ())?;
    }
    Ok(())
}

/// Deletes all of the caller's own follow links to `target` (both directions).
/// Idempotent. Peers that already saw the follow may keep a copy.
#[hdk_extern]
pub fn unfollow(target: AgentPubKey) -> ExternResult<()> {
    let me = me()?;
    if target == me {
        return Err(err("SELF_FOLLOW", "agents cannot follow themselves"));
    }
    let target_any: AnyLinkableHash = target.clone().into();
    let me_any: AnyLinkableHash = me.clone().into();
    delete_links(targets(
        &links_by(me.clone(), LinkTypes::FollowerToFollowing, &me)?,
        &target_any,
    ))?;
    delete_links(targets(
        &links_by(target, LinkTypes::FollowingToFollower, &me)?,
        &me_any,
    ))?;
    Ok(())
}

fn following_of(agent: &AgentPubKey) -> ExternResult<Vec<AgentPubKey>> {
    let links = dedupe_links(links_by(
        agent.clone(),
        LinkTypes::FollowerToFollowing,
        agent,
    )?);
    let mut seen = HashSet::new();
    Ok(links
        .into_iter()
        .filter_map(|l| l.target.into_agent_pub_key())
        .filter(|t| t != agent && seen.insert(t.clone()))
        .collect())
}

/// Agents `agent` follows (deduped, earliest follow first). Only links created
/// by `agent` count.
#[hdk_extern]
pub fn get_following(agent: AgentPubKey) -> ExternResult<Vec<AgentPubKey>> {
    following_of(&agent)
}

/// Agents following `agent` (deduped, earliest first). Only links whose creator
/// is the follower (link target) count.
#[hdk_extern]
pub fn get_followers(agent: AgentPubKey) -> ExternResult<Vec<AgentPubKey>> {
    let links = dedupe_links(links_at(agent.clone(), LinkTypes::FollowingToFollower)?);
    let mut seen = HashSet::new();
    Ok(links
        .into_iter()
        .filter_map(|l| {
            let follower = l.target.into_agent_pub_key()?;
            (follower == l.author && follower != agent).then_some(follower)
        })
        .filter(|f| seen.insert(f.clone()))
        .collect())
}

// ------------------------------------------------------------------- kudos ---

fn require_live_public(activity: &ActionHash) -> ExternResult<()> {
    if is_live_public_activity(activity)? {
        Ok(())
    } else {
        Err(err(
            "TARGET_NOT_PUBLIC",
            "target is not a live public activity",
        ))
    }
}

/// One `KudosInfo` per distinct giver (their earliest live link), oldest first.
fn kudos_of(activity: &ActionHash) -> ExternResult<Vec<KudosInfo>> {
    let links = dedupe_links(links_at(activity.clone(), LinkTypes::ActivityToKudos)?);
    let mut seen = HashSet::new();
    Ok(links
        .into_iter()
        .filter_map(|l| {
            let giver = l.target.clone().into_agent_pub_key()?;
            (giver == l.author).then_some((giver, l))
        })
        .filter(|(giver, _)| seen.insert(giver.clone()))
        .map(|(giver, l)| KudosInfo {
            giver,
            link_action_hash: l.create_link_hash,
            created_at: l.timestamp,
        })
        .collect())
}

/// Idempotent: no second link when the caller already has a live one.
#[hdk_extern]
pub fn add_kudos(activity: ActionHash) -> ExternResult<Vec<KudosInfo>> {
    require_live_public(&activity)?;
    let me = me()?;
    let me_any: AnyLinkableHash = me.clone().into();
    if targets(
        &links_by(activity.clone(), LinkTypes::ActivityToKudos, &me)?,
        &me_any,
    )
    .is_empty()
    {
        create_link(activity.clone(), me, LinkTypes::ActivityToKudos, ())?;
    }
    kudos_of(&activity)
}

/// Deletes all of the caller's own kudos links for the activity. Idempotent.
#[hdk_extern]
pub fn remove_kudos(activity: ActionHash) -> ExternResult<Vec<KudosInfo>> {
    let me = me()?;
    let me_any: AnyLinkableHash = me.clone().into();
    delete_links(targets(
        &links_by(activity.clone(), LinkTypes::ActivityToKudos, &me)?,
        &me_any,
    ))?;
    kudos_of(&activity)
}

#[hdk_extern]
pub fn get_kudos(activity: ActionHash) -> ExternResult<Vec<KudosInfo>> {
    kudos_of(&activity)
}

// ---------------------------------------------------------------- comments ---

/// Live comments on `activity`, oldest first. A comment counts only when its
/// link creator is the comment author, it is a Comment Create that references
/// this activity, and it has no delete by its author.
fn comments_of(activity: &ActionHash) -> ExternResult<Vec<CommentRecord>> {
    let mut links = dedupe_links(links_at(activity.clone(), LinkTypes::ActivityToComments)?);
    links.truncate(MAX_COMMENTS_SCANNED);
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for link in links {
        let Some(comment_hash) = link.target.into_action_hash() else {
            continue;
        };
        if !seen.insert(comment_hash.clone()) {
            continue;
        }
        let Some(resolved) = resolve(
            &comment_hash,
            UnitEntryTypes::Comment,
            GetOptions::network(),
        )?
        else {
            continue;
        };
        if resolved.meta.author != link.author {
            continue;
        }
        let comment: Comment = entry_of(&resolved.latest)?;
        if &comment.activity_hash != activity {
            continue;
        }
        out.push(CommentRecord {
            meta: resolved.meta,
            activity_hash: comment.activity_hash,
            body: comment.body,
        });
    }
    out.sort_by(|a, b| {
        order_key(a.meta.created_at, &a.meta.original_action_hash)
            .cmp(&order_key(b.meta.created_at, &b.meta.original_action_hash))
    });
    Ok(out)
}

/// Creates the Comment entry and the `ActivityToComments` index link.
#[hdk_extern]
pub fn add_comment(input: AddCommentInput) -> ExternResult<CommentRecord> {
    let body = input.body.trim().to_string();
    if body.is_empty() || body.len() > MAX_COMMENT_BYTES {
        return Err(err(
            "INVALID_INPUT",
            "comment must be 1-2000 bytes after trimming",
        ));
    }
    require_live_public(&input.activity_hash)?;
    let comment = Comment {
        activity_hash: input.activity_hash.clone(),
        body,
    };
    let comment_hash = create_entry(&EntryTypes::Comment(comment.clone()))?;
    create_link(
        input.activity_hash,
        comment_hash.clone(),
        LinkTypes::ActivityToComments,
        (),
    )?;
    let record = get(comment_hash.clone(), GetOptions::local())?
        .ok_or_else(|| err("INTERNAL", "comment not readable after write"))?;
    let action = record.action();
    let entry_hash = action
        .entry_hash()
        .cloned()
        .ok_or_else(|| err("INTERNAL", "comment action has no entry"))?;
    Ok(CommentRecord {
        meta: trailmesh_api::RecordMeta {
            original_action_hash: comment_hash.clone(),
            action_hash: comment_hash,
            entry_hash,
            author: action.author().clone(),
            created_at: action.timestamp(),
            updated_at: None,
        },
        activity_hash: comment.activity_hash,
        body: comment.body,
    })
}

#[hdk_extern]
pub fn list_comments(activity: ActionHash) -> ExternResult<Vec<CommentRecord>> {
    comments_of(&activity)
}

/// Comment author only: deletes the entry and the author's own index link(s).
/// Peers that already received the comment may keep a copy.
#[hdk_extern]
pub fn delete_comment(comment_hash: ActionHash) -> ExternResult<()> {
    let me = me()?;
    let record = get(comment_hash.clone(), GetOptions::network())?
        .ok_or_else(|| err("NOT_FOUND", "comment not found"))?;
    let action = record.action();
    if !matches!(action.data, ActionData::Create(_))
        || trailmesh_integrity::app_entry_unit(action)? != Some(UnitEntryTypes::Comment)
    {
        return Err(err("NOT_FOUND", "comment not found"));
    }
    if action.author() != &me {
        return Err(err("NOT_AUTHOR", "only the comment author may delete it"));
    }
    let comment: Comment = entry_of(&record)?;
    delete_entry(comment_hash.clone())?;
    let target: AnyLinkableHash = comment_hash.into();
    delete_links(targets(
        &links_by(comment.activity_hash, LinkTypes::ActivityToComments, &me)?,
        &target,
    ))?;
    Ok(())
}

// ------------------------------------------------------------------- feeds ---

/// Up to 100 activities: deduplicated kudos and live comment count each.
#[hdk_extern]
pub fn get_social_summaries(activities: Vec<ActionHash>) -> ExternResult<Vec<SocialSummary>> {
    check_batch(&activities, MAX_SUMMARY_BATCH)?;
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for activity in activities {
        if !seen.insert(activity.clone()) {
            continue;
        }
        let kudos = kudos_of(&activity)?;
        let comment_count = comments_of(&activity)?.len() as u32;
        out.push(SocialSummary {
            activity_hash: activity,
            kudos,
            comment_count,
        });
    }
    Ok(out)
}

/// Public activities of the caller and of up to `MAX_FEED_FOLLOWED` followed
/// agents (earliest follows first), via local cross-zome calls to
/// `activities.list_activities_by_author`; merged, deduped by original hash,
/// newest `started_at` first, at most `limit` (1..=100).
#[hdk_extern]
pub fn get_following_feed(input: FeedInput) -> ExternResult<Vec<ActivityRecord>> {
    let limit = check_limit(input.limit, MAX_FEED_LIMIT)?;
    let me = me()?;
    let mut authors = vec![me.clone()];
    authors.extend(following_of(&me)?.into_iter().take(MAX_FEED_FOLLOWED));
    public_activities_of(&authors, input.before, limit)
}
