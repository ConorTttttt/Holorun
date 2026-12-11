//! Helpers shared by the `profiles`, `social` and `clubs` coordinators (Agent 3).
//!
//! Included into the other two crates with `#[path = "../../profiles/src/shared.rs"]`
//! so the identity/version rules live in exactly one place without adding a crate.
//! Not every crate uses every helper, hence `allow(dead_code)`.
#![allow(dead_code)]

use hdk::prelude::*;
use std::collections::HashSet;
use trailmesh_api as api;
use trailmesh_api::{
    ActivityRecord, ActivityVisibility, ListByAuthorInput, RecordMeta, TrailMeshSignal,
};
use trailmesh_integrity::{app_entry_unit, UnitEntryTypes};

// ------------------------------------------------------------------ errors ---

/// `TM_ERR:<CODE>: <message>` (API contract §8). Messages never carry user data.
pub fn err(code: &str, msg: &str) -> WasmError {
    wasm_error!(WasmErrorInner::Guest(format!("TM_ERR:{code}: {msg}")))
}

/// Run a pure integrity field validator in the coordinator and map a failure to
/// `TM_ERR:INVALID_INPUT`, carrying the static validation code/message only.
pub fn require_valid(result: ExternResult<ValidateCallbackResult>) -> ExternResult<()> {
    match result? {
        ValidateCallbackResult::Valid => Ok(()),
        ValidateCallbackResult::Invalid(reason) => {
            // `reason` is "TM_INVALID:<CODE>: <static text>" (never user data).
            let detail = reason
                .strip_prefix("TM_INVALID:")
                .unwrap_or("validation failed");
            Err(err("INVALID_INPUT", detail))
        }
        ValidateCallbackResult::UnresolvedDependencies(_) => {
            Err(err("INTERNAL", "validation dependencies unavailable"))
        }
    }
}

pub fn check_limit(limit: u32, max: u32) -> ExternResult<usize> {
    if limit == 0 || limit > max {
        return Err(err("INVALID_INPUT", "limit is out of range"));
    }
    Ok(limit as usize)
}

pub fn check_batch<T>(items: &[T], max: usize) -> ExternResult<()> {
    if items.len() > max {
        return Err(err("LIMIT_EXCEEDED", "too many items in one request"));
    }
    Ok(())
}

pub fn me() -> ExternResult<AgentPubKey> {
    Ok(agent_info()?.agent_initial_pubkey)
}

// ------------------------------------------------------------ get options ---

pub fn get_options(strategy: api::GetStrategy) -> GetOptions {
    match strategy {
        api::GetStrategy::Local => GetOptions::local(),
        api::GetStrategy::Network => GetOptions::network(),
    }
}

pub fn link_strategy(strategy: api::GetStrategy) -> GetStrategy {
    match strategy {
        api::GetStrategy::Local => GetStrategy::Local,
        api::GetStrategy::Network => GetStrategy::Network,
    }
}

// ---------------------------------------------------------------- ordering ---

/// Deterministic total order used everywhere: (timestamp, hash bytes).
pub fn order_key(ts: Timestamp, hash: &ActionHash) -> (i64, Vec<u8>) {
    (ts.as_micros(), hash.get_raw_39().to_vec())
}

/// Sort links oldest first by (timestamp, create-link hash).
pub fn sort_links_oldest_first(links: &mut [Link]) {
    links.sort_by(|a, b| {
        order_key(a.timestamp, &a.create_link_hash)
            .cmp(&order_key(b.timestamp, &b.create_link_hash))
    });
}

/// Keep the earliest link per distinct (author, target); oldest first.
pub fn dedupe_links(mut links: Vec<Link>) -> Vec<Link> {
    sort_links_oldest_first(&mut links);
    let mut seen: HashSet<(AgentPubKey, AnyLinkableHash)> = HashSet::new();
    links
        .into_iter()
        .filter(|link| seen.insert((link.author.clone(), link.target.clone())))
        .collect()
}

// ------------------------------------------------------ version resolution ---

/// The resolved latest version of a record plus metadata derived from actions.
pub struct Resolved {
    pub meta: RecordMeta,
    /// Record of the latest version (Create or Update), with entry when public.
    pub latest: Record,
}

fn is_unit(action: &Action, unit: UnitEntryTypes) -> ExternResult<bool> {
    Ok(app_entry_unit(action)? == Some(unit))
}

/// Resolve a record identity (original Create action hash) per API contract §5:
/// - `None` when unknown, not a Create of `unit`, deleted, or the latest version
///   cannot be fetched;
/// - latest = Create or author Update (referencing the original) with the greatest
///   (action timestamp, action hash bytes);
/// - `RecordMeta` comes from the signed actions only.
pub fn resolve(
    original: &ActionHash,
    unit: UnitEntryTypes,
    options: GetOptions,
) -> ExternResult<Option<Resolved>> {
    let Some(Details::Record(details)) = get_details(original.clone(), options.clone())? else {
        return Ok(None);
    };
    let create = details.record.action();
    if !matches!(create.data, ActionData::Create(_)) || !is_unit(create, unit)? {
        return Ok(None);
    }
    let author = create.author().clone();
    // Only the author's deletes are valid (integrity rule); be defensive anyway.
    if details
        .deletes
        .iter()
        .any(|d| d.action().author() == &author)
    {
        return Ok(None);
    }
    let mut latest: Option<&SignedActionHashed> = None;
    for update in &details.updates {
        let action = update.action();
        let ActionData::Update(data) = &action.data else {
            continue;
        };
        if action.author() != &author
            || &data.original_action_address != original
            || !is_unit(action, unit)?
        {
            continue;
        }
        let better = match latest {
            None => true,
            Some(cur) => {
                order_key(action.timestamp(), update.action_address())
                    > order_key(cur.action().timestamp(), cur.action_address())
            }
        };
        if better {
            latest = Some(update);
        }
    }
    // An update always carries a later timestamp than the create on the same
    // chain, but compare anyway so the rule is the documented total order.
    let latest_update = latest.filter(|u| {
        order_key(u.action().timestamp(), u.action_address())
            > order_key(create.timestamp(), details.record.action_address())
    });
    let (latest_record, updated_at) = match latest_update {
        None => (details.record.clone(), None),
        Some(update) => match get(update.action_address().clone(), options)? {
            Some(record) => (record, Some(update.action().timestamp())),
            None => return Ok(None),
        },
    };
    let Some(entry_hash) = latest_record.action().entry_hash().cloned() else {
        return Ok(None);
    };
    Ok(Some(Resolved {
        meta: RecordMeta {
            original_action_hash: original.clone(),
            action_hash: latest_record.action_address().clone(),
            entry_hash,
            author,
            created_at: create.timestamp(),
            updated_at,
        },
        latest: latest_record,
    }))
}

/// Same rule over records from the caller's own source chain (`query`), used
/// for the caller's own profile and private preferences: the earliest Create of
/// `unit` is the identity; its latest own Update wins by (timestamp, hash).
pub fn resolve_own_chain(unit: UnitEntryTypes) -> ExternResult<Option<Resolved>> {
    let entry_type: EntryType = unit.try_into()?;
    let records = query(
        ChainQueryFilter::new()
            .entry_type(entry_type)
            .include_entries(true)
            .ascending(),
    )?;
    let mut create: Option<&Record> = None;
    for record in &records {
        if matches!(record.action().data, ActionData::Create(_)) && is_unit(record.action(), unit)?
        {
            create = Some(record);
            break;
        }
    }
    let Some(create) = create else {
        return Ok(None);
    };
    let original = create.action_address().clone();
    let mut latest = create;
    let mut updated_at = None;
    for record in &records {
        let ActionData::Update(data) = &record.action().data else {
            continue;
        };
        if data.original_action_address != original || !is_unit(record.action(), unit)? {
            continue;
        }
        if order_key(record.action().timestamp(), record.action_address())
            > order_key(latest.action().timestamp(), latest.action_address())
        {
            latest = record;
            updated_at = Some(record.action().timestamp());
        }
    }
    let Some(entry_hash) = latest.action().entry_hash().cloned() else {
        return Ok(None);
    };
    Ok(Some(Resolved {
        meta: RecordMeta {
            original_action_hash: original,
            action_hash: latest.action_address().clone(),
            entry_hash,
            author: create.action().author().clone(),
            created_at: create.action().timestamp(),
            updated_at,
        },
        latest: latest.clone(),
    }))
}

/// Deserialise the app entry of a record.
pub fn entry_of<T>(record: &Record) -> ExternResult<T>
where
    T: TryFrom<SerializedBytes, Error = SerializedBytesError>,
{
    record
        .entry()
        .to_app_option::<T>()
        .map_err(|_| err("INTERNAL", "stored entry could not be decoded"))?
        .ok_or_else(|| err("NOT_FOUND", "entry content is not available"))
}

/// Is `hash` the Create of a live (not deleted) PublicActivity?
/// Uses public metadata only; private activities are a different entry type.
pub fn is_live_public_activity(hash: &ActionHash) -> ExternResult<bool> {
    let Some(Details::Record(details)) = get_details(hash.clone(), GetOptions::network())? else {
        return Ok(false);
    };
    let action = details.record.action();
    if !matches!(action.data, ActionData::Create(_))
        || !is_unit(action, UnitEntryTypes::PublicActivity)?
    {
        return Ok(false);
    }
    let author = action.author();
    Ok(!details
        .deletes
        .iter()
        .any(|d| d.action().author() == author))
}

// ------------------------------------------------------------- activities ---

/// Public activities of `authors` via local cross-zome calls to
/// `activities.list_activities_by_author` (same cell, so the call runs as this
/// agent with author capability). Merged, deduplicated by original hash, sorted
/// by `started_at` desc (ties: original hash), cut to `limit`. Only records with
/// `visibility == Public` are kept (defence in depth).
pub fn public_activities_of(
    authors: &[AgentPubKey],
    before: Option<Timestamp>,
    limit: usize,
) -> ExternResult<Vec<ActivityRecord>> {
    let mut merged: Vec<ActivityRecord> = Vec::new();
    for author in authors {
        let input = ListByAuthorInput {
            author: author.clone(),
            activity_type: None,
            before,
            limit: limit as u32,
            strategy: api::GetStrategy::Network,
        };
        let response = call(
            CallTargetCell::Local,
            "activities",
            FunctionName::from("list_activities_by_author"),
            None,
            input,
        )
        // Host/callee error text is not surfaced (it can embed conductor details).
        .map_err(|_| err("INTERNAL", "activities zome call failed"))?;
        let records: Vec<ActivityRecord> = match response {
            ZomeCallResponse::Ok(io) => io
                .decode()
                .map_err(|_| err("INTERNAL", "activities response could not be decoded"))?,
            // Never format the response: Unauthorized variants carry cap secrets.
            _ => return Err(err("INTERNAL", "activities zome call failed")),
        };
        merged.extend(
            records
                .into_iter()
                .filter(|r| r.visibility == ActivityVisibility::Public),
        );
    }
    merged.sort_by(|a, b| {
        b.summary
            .started_at
            .cmp(&a.summary.started_at)
            .then_with(|| {
                a.meta
                    .original_action_hash
                    .get_raw_39()
                    .cmp(b.meta.original_action_hash.get_raw_39())
            })
    });
    let mut seen: HashSet<ActionHash> = HashSet::new();
    let mut out = Vec::new();
    for record in merged {
        if !seen.insert(record.meta.original_action_hash.clone()) {
            continue;
        }
        out.push(record);
        if out.len() >= limit {
            break;
        }
    }
    Ok(out)
}

// ---------------------------------------------------------------- signals ---

/// `post_commit` body: emit `LocalChange { zome, kind, action_hash }` per action.
/// Hashes only, never entry content.
pub fn signal_local_changes(zome: &str, committed: Vec<SignedActionHashed>) {
    for action in committed {
        let kind = match action.action().data {
            ActionData::Create(_) => "create",
            ActionData::Update(_) => "update",
            ActionData::Delete(_) => "delete",
            ActionData::CreateLink(_) => "create_link",
            ActionData::DeleteLink(_) => "delete_link",
            _ => continue,
        };
        let signal = TrailMeshSignal::LocalChange {
            zome: zome.to_string(),
            kind: kind.to_string(),
            action_hash: action.action_address().clone(),
        };
        // Signals are best-effort UI hints; a failure must not fail the commit.
        let _ = emit_signal(signal);
    }
}
