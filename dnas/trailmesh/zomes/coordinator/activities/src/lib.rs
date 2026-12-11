//! `activities` coordinator zome (Agent 2, activity engine).
//!
//! Implements docs/API_CONTRACT.md §5-§7 for activities.
//!
//! # Record identity and version resolution
//! - Identity = the original **Create** action hash. Every update calls
//!   `update_entry(original_action_hash, ..)`; integrity validation rejects updates
//!   whose `original_action_address` is itself an Update, or whose author differs
//!   from the Create's author.
//! - Latest version = the Update with the greatest `(action timestamp, action hash
//!   raw 39 bytes)` among the Updates of the original (or the Create when there are
//!   none). Updates/Deletes by anyone other than the Create author are ignored
//!   (validation rejects them anyway), so every peer resolves the same latest version
//!   from the same set of actions.
//! - A record with any Delete (by its author) is deleted: excluded from lists,
//!   `get_activity` returns `None`, `get_activity_history` returns `[]`.
//! - `RecordMeta` is derived only from actions: author/created_at from the Create,
//!   `updated_at` from the latest Update, `entry_hash` of the latest version.
//!
//! # Data sources
//! - The caller's own records (public and private) are read from the local source
//!   chain with `query` (private entries only exist there). `query` includes the
//!   current call's scratch space, so freshly written records can be read back.
//! - Other agents' records are public only and read with `get_details` on the
//!   original Create honouring the caller's `GetStrategy`; the latest Update's
//!   entry is then fetched with `get`.
//!
//! # Discovery index
//! Public activities have two index links (`AgentToPublicActivities`,
//! `ActivityDayBucket`) whose target is the original Create and whose tag is an
//! `ActivityIndexTag`. Readers filter by tag before fetching entries, then verify the
//! tag against the resolved latest version: a link whose tag no longer matches the
//! record's `activity_type`/`started_at` is a stale index entry and is skipped (the
//! author re-indexes on such updates).

use std::collections::{HashMap, HashSet};

use hdk::prelude::*;
use trailmesh_api::{
    ActivityPage, ActivityRecord, ActivityVisibility, CreateActivityInput, DiscoveryInput,
    GetActivityInput, GetStrategy as ApiStrategy, ListByAuthorInput, ListMyActivitiesInput,
    RecordMeta, SharingStatus, TrailMeshSignal, UpdateActivityInput, UpdateActivityOutput,
};
use trailmesh_integrity::{
    activity_day_bucket_hash, activity_day_path, app_entry_unit, day_index,
    validate_activity_summary, ActivityIndexTag, ActivitySummary, ActivityType, EntryTypes,
    LinkTypes, PrivateActivity, PublicActivity, RestrictedVisibility, UnitEntryTypes,
    ACTIVITY_INDEX_TAG_VERSION, MAX_ACTIVITY_ENTRY_BYTES, MICROS_PER_DAY,
};

const ZOME_NAME: &str = "activities";
/// Upper bound for `limit` inputs.
const MAX_LIMIT: u32 = 100;
/// Upper bound for `DiscoveryInput::max_days`.
const MAX_DISCOVERY_DAYS: u32 = 60;
/// Extra record resolutions allowed beyond `2 * limit` per list call (bounds the
/// work caused by stale or dangling index links).
const RESOLVE_BUDGET_SLACK: usize = 20;

// ================================================================ callbacks ===

#[hdk_extern]
pub fn init() -> ExternResult<InitCallbackResult> {
    Ok(InitCallbackResult::Pass)
}

/// Emits one `LocalChange` signal (hashes only) per committed action.
#[hdk_extern(infallible)]
pub fn post_commit(committed_actions: Vec<SignedActionHashed>) {
    for action in committed_actions {
        let kind = match action.action().data {
            ActionData::Create(_) => "create",
            ActionData::Update(_) => "update",
            ActionData::Delete(_) => "delete",
            ActionData::CreateLink(_) => "create_link",
            ActionData::DeleteLink(_) => "delete_link",
            _ => continue,
        };
        // A failed signal must not affect the committed data; nothing to log
        // (conductor errors are never surfaced).
        let _ = emit_signal(TrailMeshSignal::LocalChange {
            zome: ZOME_NAME.to_string(),
            kind: kind.to_string(),
            action_hash: action.action_address().clone(),
        });
    }
}

// ============================================================ zome functions ===

#[hdk_extern]
pub fn create_activity(input: CreateActivityInput) -> ExternResult<ActivityRecord> {
    let original = create_record(
        input.summary,
        input.visibility,
        input.club_hash,
        input.confirm_public,
    )?;
    read_back(&original)
}

#[hdk_extern]
pub fn get_activity(input: GetActivityInput) -> ExternResult<Option<ActivityRecord>> {
    let mut ctx = Ctx::new(input.strategy)?;
    ctx.resolve(&input.original_action_hash)
}

/// Every version (Create first, then Updates by `(timestamp, hash)` ascending),
/// each as an `ActivityRecord` whose `meta.action_hash`/`entry_hash` are that
/// version's and whose `updated_at` is that version's timestamp (None for the
/// Create). Returns `[]` for unknown, inaccessible (others' private) or deleted
/// records. Versions whose entry cannot be fetched are omitted.
#[hdk_extern]
pub fn get_activity_history(original_action_hash: ActionHash) -> ExternResult<Vec<ActivityRecord>> {
    let own = OwnChain::load()?;
    if own.contains(&original_action_hash) {
        return own.history(&original_action_hash);
    }
    let options = GetOptions::network();
    let Some(net) = NetworkRecord::fetch(&original_action_hash, options.clone())? else {
        return Ok(vec![]);
    };
    if net.deleted {
        return Ok(vec![]);
    }
    let mut out = Vec::with_capacity(net.updates.len() + 1);
    if let Some(r) = record_from(&original_action_hash, net.create.action(), &net.create)? {
        out.push(r);
    }
    for update in &net.updates {
        if let Some(record) = get(update.action_address().clone(), options.clone())? {
            if let Some(r) = record_from(&original_action_hash, net.create.action(), &record)? {
                out.push(r);
            }
        }
    }
    Ok(out)
}

#[hdk_extern]
pub fn update_activity(input: UpdateActivityInput) -> ExternResult<UpdateActivityOutput> {
    let original = input.original_action_hash.clone();
    let own = OwnChain::load()?;
    let Some(create) = own.creates.get(&original) else {
        return Err(not_found_or_not_author(&original)?);
    };
    if own.deleted.contains(&original) {
        return Err(tm_err("NOT_FOUND", "activity not found"));
    }
    let latest = own.latest_version(&original).unwrap_or(create);
    if latest.action_address() != &input.previous_action_hash {
        return Err(tm_err(
            "STALE_UPDATE",
            "activity was changed since it was read; reload and retry",
        ));
    }
    let old_public = app_entry_unit(create.action())? == Some(UnitEntryTypes::PublicActivity);
    let new_public = input.visibility == ActivityVisibility::Public;
    check_input(&input.summary, input.visibility, input.confirm_public)?;

    if old_public != new_public {
        // Visibility class change: new identity, old record deleted and de-indexed.
        let new_original = create_record(
            input.summary,
            input.visibility,
            input.club_hash,
            input.confirm_public,
        )?;
        delete_entry(original.clone())?;
        if old_public {
            delete_own_index_links(&original)?;
        }
        return Ok(UpdateActivityOutput {
            record: read_back(&new_original)?,
            replaced_original_action_hash: Some(original),
        });
    }

    if new_public {
        let old_summary = decode_summary(latest)?;
        let reindex = old_summary
            .as_ref()
            .map(|s| {
                s.started_at != input.summary.started_at
                    || s.activity_type != input.summary.activity_type
            })
            .unwrap_or(true);
        let tag = index_tag(&input.summary);
        let started_at = input.summary.started_at;
        update_entry(
            original.clone(),
            EntryTypes::PublicActivity(PublicActivity {
                summary: input.summary,
            }),
        )?;
        if reindex {
            delete_own_index_links(&original)?;
            create_index_links(&original, tag, started_at)?;
        }
    } else {
        update_entry(
            original.clone(),
            EntryTypes::PrivateActivity(private_entry(
                input.summary,
                input.visibility,
                input.club_hash,
            )),
        )?;
    }
    Ok(UpdateActivityOutput {
        record: read_back(&original)?,
        replaced_original_action_hash: None,
    })
}

/// Author only. Deletes the original Create (one Delete action) and withdraws the
/// activity's own index links. Deleting an already deleted activity is a no-op.
/// Copies other peers already hold cannot be erased.
#[hdk_extern]
pub fn delete_activity(original_action_hash: ActionHash) -> ExternResult<()> {
    let own = OwnChain::load()?;
    let Some(create) = own.creates.get(&original_action_hash) else {
        return Err(not_found_or_not_author(&original_action_hash)?);
    };
    if own.deleted.contains(&original_action_hash) {
        return Ok(());
    }
    let public = app_entry_unit(create.action())? == Some(UnitEntryTypes::PublicActivity);
    delete_entry(original_action_hash.clone())?;
    if public {
        delete_own_index_links(&original_action_hash)?;
    }
    Ok(())
}

/// The caller's own live activities (public and private) from the source chain,
/// newest `started_at` first (ties: original action hash descending).
#[hdk_extern]
pub fn list_my_activities(input: ListMyActivitiesInput) -> ExternResult<Vec<ActivityRecord>> {
    let own = OwnChain::load()?;
    let mut out = Vec::new();
    for original in &own.order {
        if let Some(record) = own.latest(original)? {
            if input
                .activity_type
                .is_none_or(|t| record.summary.activity_type == t)
            {
                out.push(record);
            }
        }
    }
    sort_newest_first(&mut out);
    Ok(out)
}

/// Public activities of `author` via `AgentToPublicActivities` links. Links are
/// filtered by tag (`activity_type`, `before`) before any entry fetch, sorted by tag
/// `started_at` descending, then resolved in that order until `limit` records are
/// collected (at most `2 * limit + 20` resolutions). Deleted, unavailable and
/// stale-index records are skipped. Output sorted newest `started_at` first.
#[hdk_extern]
pub fn list_activities_by_author(input: ListByAuthorInput) -> ExternResult<Vec<ActivityRecord>> {
    check_limit(input.limit)?;
    let limit = input.limit as usize;
    let mut query = LinkQuery::try_new(input.author.clone(), LinkTypes::AgentToPublicActivities)?
        .author(input.author.clone());
    if let Some(t) = input.activity_type {
        query = query.tag_prefix(type_tag_prefix(t));
    }
    let links = get_links(query, hdk_strategy(input.strategy))?;
    let candidates = candidates_from_links(links, |tag| {
        input.activity_type.is_none_or(|t| tag.activity_type == t)
            && input.before.is_none_or(|b| tag.started_at < b)
    });

    let mut ctx = Ctx::new(input.strategy)?;
    let mut out = Vec::new();
    let mut returned = HashSet::new();
    let budget = resolve_budget(limit);
    for (attempts, c) in candidates.iter().enumerate() {
        if out.len() >= limit || attempts >= budget {
            break;
        }
        if returned.contains(&c.target) {
            continue;
        }
        if let Some(record) = ctx.resolve_indexed(c)? {
            returned.insert(c.target.clone());
            out.push(record);
        }
    }
    sort_newest_first(&mut out);
    Ok(out)
}

/// Discovery feed: walks day buckets backwards.
///
/// Window: `start = before.unwrap_or(now)`; only activities with
/// `started_at < start` are returned. Buckets are scanned from the day containing
/// `start - 1µs` backwards for at most `max_days` days. Within a day, candidates
/// are sorted by tag `started_at` descending (ties: target hash descending) and
/// resolved until `limit` items are collected or the resolution budget
/// (`2 * limit + 20`) is spent. Items come out newest `started_at` first.
///
/// `next_before` rule:
/// - stopped early (limit reached before the window was exhausted, or budget spent):
///   `Some(started_at of the last examined candidate)` — more may exist;
/// - whole window scanned: `Some(start of the oldest scanned day, 00:00 UTC)` so the
///   next call continues with the preceding day;
/// - `None` only when the scan reached the Unix-epoch day (day index <= 0).
///
/// Known limitation: candidates sharing exactly the `started_at` (µs) of the last
/// examined candidate but not yet examined are skipped by the next page.
#[hdk_extern]
pub fn list_recent_public_activities(input: DiscoveryInput) -> ExternResult<ActivityPage> {
    check_limit(input.limit)?;
    if input.max_days == 0 || input.max_days > MAX_DISCOVERY_DAYS {
        return Err(tm_err("INVALID_INPUT", "max_days must be between 1 and 60"));
    }
    let limit = input.limit as usize;
    let start = match input.before {
        Some(b) => b,
        None => sys_time()?,
    };
    let first_day = day_index(Timestamp::from_micros(start.as_micros().saturating_sub(1)));
    let strategy = hdk_strategy(input.strategy);
    let budget = resolve_budget(limit);

    let mut ctx = Ctx::new(input.strategy)?;
    let mut items: Vec<ActivityRecord> = Vec::new();
    let mut returned = HashSet::new();
    let mut attempts = 0usize;
    let mut last_examined: Option<Timestamp> = None;
    let mut oldest_scanned = first_day;
    let mut stopped_early = false;

    'days: for offset in 0..i64::from(input.max_days) {
        if items.len() >= limit || attempts >= budget {
            stopped_early = true;
            break;
        }
        let day = first_day - offset;
        oldest_scanned = day;
        let base = activity_day_path(day).path_entry_hash()?;
        let mut query = LinkQuery::try_new(base, LinkTypes::ActivityDayBucket)?;
        if let Some(t) = input.activity_type {
            query = query.tag_prefix(type_tag_prefix(t));
        }
        let links = get_links(query, strategy)?;
        let candidates = candidates_from_links(links, |tag| {
            day_index(tag.started_at) == day
                && tag.started_at < start
                && input.activity_type.is_none_or(|t| tag.activity_type == t)
        });
        for c in &candidates {
            if items.len() >= limit || attempts >= budget {
                stopped_early = true;
                break 'days;
            }
            if returned.contains(&c.target) {
                continue;
            }
            attempts += 1;
            last_examined = Some(c.tag.started_at);
            if let Some(record) = ctx.resolve_indexed(c)? {
                returned.insert(c.target.clone());
                items.push(record);
            }
        }
    }

    let next_before = if stopped_early {
        last_examined.or_else(|| day_start(oldest_scanned))
    } else {
        day_start(oldest_scanned)
    };
    Ok(ActivityPage { items, next_before })
}

// =============================================================== writing ===

/// Validates the input and commits a new record (plus index links when public).
/// Returns the new original action hash.
fn create_record(
    summary: ActivitySummary,
    visibility: ActivityVisibility,
    club_hash: Option<ActionHash>,
    confirm_public: bool,
) -> ExternResult<ActionHash> {
    check_input(&summary, visibility, confirm_public)?;
    if visibility == ActivityVisibility::Public {
        let tag = index_tag(&summary);
        let started_at = summary.started_at;
        let hash = create_entry(EntryTypes::PublicActivity(PublicActivity { summary }))?;
        create_index_links(&hash, tag, started_at)?;
        Ok(hash)
    } else {
        // followers/club fail closed: private entry, never linked, never public.
        create_entry(EntryTypes::PrivateActivity(private_entry(
            summary, visibility, club_hash,
        )))
    }
}

/// Coordinator-side input checks (private entries' content is never seen by
/// network validators, so the same rules are enforced here for every visibility).
fn check_input(
    summary: &ActivitySummary,
    visibility: ActivityVisibility,
    confirm_public: bool,
) -> ExternResult<()> {
    let public = visibility == ActivityVisibility::Public;
    if public && !confirm_public {
        return Err(tm_err(
            "CONFIRMATION_REQUIRED",
            "publishing an activity requires explicit confirmation",
        ));
    }
    if let ValidateCallbackResult::Invalid(reason) = validate_activity_summary(summary)? {
        // `reason` is a fixed "TM_INVALID:<CODE>: <text>" string without user data.
        return Err(tm_err("INVALID_INPUT", &reason));
    }
    if public {
        let entry = PublicActivity {
            summary: summary.clone(),
        };
        let bytes = SerializedBytes::try_from(&entry).map_err(|e| wasm_error!(e))?;
        if bytes.bytes().len() > MAX_ACTIVITY_ENTRY_BYTES {
            return Err(tm_err(
                "INVALID_INPUT",
                "TM_INVALID:ENTRY_TOO_LARGE: serialised activity exceeds the size limit",
            ));
        }
    }
    Ok(())
}

fn private_entry(
    summary: ActivitySummary,
    visibility: ActivityVisibility,
    club_hash: Option<ActionHash>,
) -> PrivateActivity {
    let visibility = match visibility {
        ActivityVisibility::Followers => RestrictedVisibility::Followers,
        ActivityVisibility::Club => RestrictedVisibility::Club,
        // Private, and defensively anything else: never public from here.
        ActivityVisibility::Private | ActivityVisibility::Public => RestrictedVisibility::Private,
    };
    let club_hash = match visibility {
        RestrictedVisibility::Club => club_hash,
        _ => None,
    };
    PrivateActivity {
        summary,
        visibility,
        club_hash,
    }
}

fn index_tag(summary: &ActivitySummary) -> ActivityIndexTag {
    ActivityIndexTag {
        activity_type: summary.activity_type,
        started_at: summary.started_at,
    }
}

fn create_index_links(
    original: &ActionHash,
    tag: ActivityIndexTag,
    started_at: Timestamp,
) -> ExternResult<()> {
    let me = my_pub_key()?;
    create_link(
        me,
        original.clone(),
        LinkTypes::AgentToPublicActivities,
        tag.encode(),
    )?;
    create_link(
        activity_day_bucket_hash(started_at)?,
        original.clone(),
        LinkTypes::ActivityDayBucket,
        tag.encode(),
    )?;
    Ok(())
}

/// Deletes every live activity index link (both types) that the caller created
/// for `original`. Uses the caller's own source chain, so it finds the links even
/// before they are visible on the DHT and never touches other agents' links.
fn delete_own_index_links(original: &ActionHash) -> ExternResult<()> {
    let target = AnyLinkableHash::from(original.clone());
    let records = query(
        ChainQueryFilter::new()
            .action_type(ActionType::CreateLink)
            .action_type(ActionType::DeleteLink),
    )?;
    let deleted: HashSet<ActionHash> = records
        .iter()
        .filter_map(|r| match &r.action().data {
            ActionData::DeleteLink(d) => Some(d.link_add_address.clone()),
            _ => None,
        })
        .collect();
    for record in &records {
        let ActionData::CreateLink(data) = &record.action().data else {
            continue;
        };
        if data.target_address != target || deleted.contains(record.action_address()) {
            continue;
        }
        if matches!(
            LinkTypes::from_type(data.zome_index, data.link_type)?,
            Some(LinkTypes::AgentToPublicActivities) | Some(LinkTypes::ActivityDayBucket)
        ) {
            delete_link(record.action_address().clone(), GetOptions::network())?;
        }
    }
    Ok(())
}

/// Reads a record the caller just wrote (same call) from the source chain.
fn read_back(original: &ActionHash) -> ExternResult<ActivityRecord> {
    OwnChain::load()?
        .latest(original)?
        .ok_or_else(|| tm_err("INTERNAL", "written activity could not be read back"))
}

/// Error for a hash that is not one of the caller's activity Creates.
fn not_found_or_not_author(original: &ActionHash) -> ExternResult<WasmError> {
    let me = my_pub_key()?;
    if let Some(Details::Record(details)) = get_details(original.clone(), GetOptions::network())? {
        let action = details.record.action();
        let is_activity_create = matches!(action.data, ActionData::Create(_))
            && matches!(
                app_entry_unit(action)?,
                Some(UnitEntryTypes::PublicActivity) | Some(UnitEntryTypes::PrivateActivity)
            );
        if is_activity_create && action.author() != &me {
            return Ok(tm_err(
                "NOT_AUTHOR",
                "only the activity author may change it",
            ));
        }
    }
    Ok(tm_err("NOT_FOUND", "activity not found"))
}

// =============================================================== reading ===

/// The caller's activity actions from the local source chain.
struct OwnChain {
    /// Activity Creates by original hash.
    creates: HashMap<ActionHash, Record>,
    /// Creates in chain order.
    order: Vec<ActionHash>,
    /// Updates grouped by `original_action_address`.
    updates: HashMap<ActionHash, Vec<Record>>,
    /// Addresses referenced by the caller's Delete actions.
    deleted: HashSet<ActionHash>,
}

impl OwnChain {
    fn load() -> ExternResult<Self> {
        let records = query(
            ChainQueryFilter::new()
                .entry_type(EntryType::try_from(UnitEntryTypes::PublicActivity)?)
                .entry_type(EntryType::try_from(UnitEntryTypes::PrivateActivity)?)
                .include_entries(true),
        )?;
        let mut chain = OwnChain {
            creates: HashMap::new(),
            order: Vec::new(),
            updates: HashMap::new(),
            deleted: HashSet::new(),
        };
        for record in records {
            match &record.action().data {
                ActionData::Create(_) => {
                    let hash = record.action_address().clone();
                    if !chain.creates.contains_key(&hash) {
                        chain.order.push(hash.clone());
                        chain.creates.insert(hash, record);
                    }
                }
                ActionData::Update(u) => {
                    chain
                        .updates
                        .entry(u.original_action_address.clone())
                        .or_default()
                        .push(record);
                }
                _ => {}
            }
        }
        for record in query(ChainQueryFilter::new().action_type(ActionType::Delete))? {
            if let ActionData::Delete(d) = &record.action().data {
                chain.deleted.insert(d.deletes_address.clone());
            }
        }
        Ok(chain)
    }

    fn contains(&self, original: &ActionHash) -> bool {
        self.creates.contains_key(original)
    }

    /// Latest Update by `(timestamp, hash bytes)`, if any.
    fn latest_version(&self, original: &ActionHash) -> Option<&Record> {
        self.updates
            .get(original)?
            .iter()
            .max_by(|a, b| version_key(a.signed_action()).cmp(&version_key(b.signed_action())))
    }

    /// Latest version as an `ActivityRecord`; `None` when unknown or deleted.
    fn latest(&self, original: &ActionHash) -> ExternResult<Option<ActivityRecord>> {
        let Some(create) = self.creates.get(original) else {
            return Ok(None);
        };
        if self.deleted.contains(original) {
            return Ok(None);
        }
        let version = self.latest_version(original).unwrap_or(create);
        record_from(original, create.action(), version)
    }

    fn history(&self, original: &ActionHash) -> ExternResult<Vec<ActivityRecord>> {
        let Some(create) = self.creates.get(original) else {
            return Ok(vec![]);
        };
        if self.deleted.contains(original) {
            return Ok(vec![]);
        }
        let mut updates: Vec<&Record> = self
            .updates
            .get(original)
            .map(|v| v.iter().collect())
            .unwrap_or_default();
        updates.sort_by_key(|r| version_key(r.signed_action()));
        let mut out = Vec::with_capacity(updates.len() + 1);
        for version in std::iter::once(create).chain(updates) {
            if let Some(r) = record_from(original, create.action(), version)? {
                out.push(r);
            }
        }
        Ok(out)
    }
}

/// A public record fetched from the DHT with author-filtered updates.
struct NetworkRecord {
    create: Record,
    /// Valid-looking Updates by the Create author, sorted oldest first.
    updates: Vec<SignedActionHashed>,
    deleted: bool,
}

impl NetworkRecord {
    /// `None` unless `original` is a valid PublicActivity Create with content.
    fn fetch(original: &ActionHash, options: GetOptions) -> ExternResult<Option<Self>> {
        let Some(Details::Record(details)) = get_details(original.clone(), options)? else {
            return Ok(None);
        };
        if details.validation_status != ValidationStatus::Valid {
            return Ok(None);
        }
        let create = details.record;
        let action = create.action();
        if !matches!(action.data, ActionData::Create(_))
            || app_entry_unit(action)? != Some(UnitEntryTypes::PublicActivity)
        {
            return Ok(None);
        }
        let author = action.author().clone();
        let deleted = details
            .deletes
            .iter()
            .any(|d| d.action().author() == &author);
        let mut updates = Vec::new();
        for u in details.updates {
            let ok = u.action().author() == &author
                && matches!(&u.action().data,
                    ActionData::Update(d) if &d.original_action_address == original)
                && app_entry_unit(u.action())? == Some(UnitEntryTypes::PublicActivity);
            if ok {
                updates.push(u);
            }
        }
        updates.sort_by_key(version_key);
        Ok(Some(NetworkRecord {
            create,
            updates,
            deleted,
        }))
    }
}

/// Per-call resolver with a cache (dedupes repeated fetches of the same record).
struct Ctx {
    options: GetOptions,
    own: Option<OwnChain>,
    cache: HashMap<ActionHash, Option<ActivityRecord>>,
}

impl Ctx {
    fn new(strategy: ApiStrategy) -> ExternResult<Self> {
        Ok(Ctx {
            options: GetOptions::from(hdk_strategy(strategy)),
            own: None,
            cache: HashMap::new(),
        })
    }

    fn own(&mut self) -> ExternResult<&OwnChain> {
        if self.own.is_none() {
            self.own = Some(OwnChain::load()?);
        }
        self.own
            .as_ref()
            .ok_or_else(|| tm_err("INTERNAL", "source chain unavailable"))
    }

    /// Latest live version of `original` (own records of any visibility, others'
    /// public records). `None` when unknown, inaccessible or deleted.
    fn resolve(&mut self, original: &ActionHash) -> ExternResult<Option<ActivityRecord>> {
        if let Some(hit) = self.cache.get(original) {
            return Ok(hit.clone());
        }
        let resolved = if self.own()?.contains(original) {
            self.own()?.latest(original)?
        } else {
            self.resolve_network(original)?
        };
        self.cache.insert(original.clone(), resolved.clone());
        Ok(resolved)
    }

    fn resolve_network(&self, original: &ActionHash) -> ExternResult<Option<ActivityRecord>> {
        let Some(net) = NetworkRecord::fetch(original, self.options.clone())? else {
            return Ok(None);
        };
        if net.deleted {
            return Ok(None);
        }
        match net.updates.last() {
            None => record_from(original, net.create.action(), &net.create),
            Some(latest) => match get(latest.action_address().clone(), self.options.clone())? {
                Some(version) => record_from(original, net.create.action(), &version),
                // The latest version is not available under this strategy: report the
                // record as unavailable rather than presenting stale content as latest.
                None => Ok(None),
            },
        }
    }

    /// Resolves an index candidate and checks it against its link: public, authored
    /// by the link author, and the latest version still matches the tag.
    fn resolve_indexed(&mut self, c: &Candidate) -> ExternResult<Option<ActivityRecord>> {
        // Own private records are never indexed; only public ones are accepted.
        let Some(record) = self.resolve(&c.target)? else {
            return Ok(None);
        };
        let matches = record.visibility == ActivityVisibility::Public
            && record.meta.author == c.link_author
            && record.summary.activity_type == c.tag.activity_type
            && record.summary.started_at == c.tag.started_at;
        Ok(matches.then_some(record))
    }
}

/// Builds an `ActivityRecord` from the original Create action and one version
/// record (Create or Update) carrying its entry. `None` if the entry is absent
/// (e.g. another agent's private entry).
fn record_from(
    original: &ActionHash,
    create: &Action,
    version: &Record,
) -> ExternResult<Option<ActivityRecord>> {
    let action = version.action();
    let Some(entry_hash) = action.entry_hash().cloned() else {
        return Ok(None);
    };
    let updated_at = match action.data {
        ActionData::Update(_) => Some(action.timestamp()),
        _ => None,
    };
    let meta = RecordMeta {
        original_action_hash: original.clone(),
        action_hash: version.action_address().clone(),
        entry_hash,
        author: create.author().clone(),
        created_at: create.timestamp(),
        updated_at,
    };
    let record = match app_entry_unit(action)? {
        Some(UnitEntryTypes::PublicActivity) => {
            let Some(entry) = decode::<PublicActivity>(version)? else {
                return Ok(None);
            };
            ActivityRecord {
                meta,
                summary: entry.summary,
                visibility: ActivityVisibility::Public,
                sharing_status: SharingStatus::Published,
                club_hash: None,
            }
        }
        Some(UnitEntryTypes::PrivateActivity) => {
            let Some(entry) = decode::<PrivateActivity>(version)? else {
                return Ok(None);
            };
            let (visibility, sharing_status) = match entry.visibility {
                RestrictedVisibility::Private => {
                    (ActivityVisibility::Private, SharingStatus::Private)
                }
                RestrictedVisibility::Followers => (
                    ActivityVisibility::Followers,
                    SharingStatus::RestrictedUnavailable,
                ),
                RestrictedVisibility::Club => (
                    ActivityVisibility::Club,
                    SharingStatus::RestrictedUnavailable,
                ),
            };
            ActivityRecord {
                meta,
                summary: entry.summary,
                visibility,
                sharing_status,
                club_hash: entry.club_hash,
            }
        }
        _ => return Ok(None),
    };
    Ok(Some(record))
}

fn decode<T>(record: &Record) -> ExternResult<Option<T>>
where
    T: TryFrom<SerializedBytes, Error = SerializedBytesError>,
{
    record
        .entry()
        .to_app_option::<T>()
        .map_err(|_| tm_err("INTERNAL", "stored activity could not be decoded"))
}

/// Summary of a version record (public or private), if its entry is present.
fn decode_summary(version: &Record) -> ExternResult<Option<ActivitySummary>> {
    Ok(match app_entry_unit(version.action())? {
        Some(UnitEntryTypes::PublicActivity) => {
            decode::<PublicActivity>(version)?.map(|e| e.summary)
        }
        Some(UnitEntryTypes::PrivateActivity) => {
            decode::<PrivateActivity>(version)?.map(|e| e.summary)
        }
        _ => None,
    })
}

// =============================================================== indexes ===

/// One (target, tag) pair from an index link.
struct Candidate {
    target: ActionHash,
    tag: ActivityIndexTag,
    link_author: AgentPubKey,
}

/// Decodes, filters and dedupes index links (by target + tag; for duplicate links
/// the earliest-created one is kept), sorted by tag `started_at` descending, ties
/// by target hash bytes descending. Malformed links are ignored.
fn candidates_from_links(
    mut links: Vec<Link>,
    keep: impl Fn(&ActivityIndexTag) -> bool,
) -> Vec<Candidate> {
    links.sort_by(|a, b| {
        (a.timestamp, a.create_link_hash.get_raw_39())
            .cmp(&(b.timestamp, b.create_link_hash.get_raw_39()))
    });
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for link in links {
        let Some(tag) = ActivityIndexTag::decode(&link.tag) else {
            continue;
        };
        let Some(target) = link.target.clone().into_action_hash() else {
            continue;
        };
        if !keep(&tag) {
            continue;
        }
        if !seen.insert((target.clone(), tag.started_at, tag.activity_type.code())) {
            continue;
        }
        out.push(Candidate {
            target,
            tag,
            link_author: link.author,
        });
    }
    out.sort_by(|a, b| {
        (b.tag.started_at, b.target.get_raw_39()).cmp(&(a.tag.started_at, a.target.get_raw_39()))
    });
    out
}

/// Tag prefix `[version][type code]` for server-side type filtering.
fn type_tag_prefix(t: ActivityType) -> LinkTag {
    LinkTag::new(vec![ACTIVITY_INDEX_TAG_VERSION, t.code()])
}

fn day_start(day: i64) -> Option<Timestamp> {
    if day <= 0 {
        return None;
    }
    day.checked_mul(MICROS_PER_DAY).map(Timestamp::from_micros)
}

// =============================================================== helpers ===

fn tm_err(code: &str, msg: &str) -> WasmError {
    wasm_error!(WasmErrorInner::Guest(format!("TM_ERR:{code}: {msg}")))
}

fn check_limit(limit: u32) -> ExternResult<()> {
    if limit == 0 || limit > MAX_LIMIT {
        return Err(tm_err("INVALID_INPUT", "limit must be between 1 and 100"));
    }
    Ok(())
}

fn resolve_budget(limit: usize) -> usize {
    limit.saturating_mul(2).saturating_add(RESOLVE_BUDGET_SLACK)
}

fn hdk_strategy(s: ApiStrategy) -> GetStrategy {
    match s {
        ApiStrategy::Local => GetStrategy::Local,
        ApiStrategy::Network => GetStrategy::Network,
    }
}

fn my_pub_key() -> ExternResult<AgentPubKey> {
    Ok(agent_info()?.agent_initial_pubkey)
}

/// Deterministic total order of versions: (action timestamp, action hash bytes).
fn version_key(action: &SignedActionHashed) -> (Timestamp, Vec<u8>) {
    (
        action.action().timestamp(),
        action.action_address().get_raw_39().to_vec(),
    )
}

/// Newest `started_at` first; ties by original action hash bytes descending.
fn sort_newest_first(records: &mut [ActivityRecord]) {
    records.sort_by(|a, b| {
        (
            b.summary.started_at,
            b.meta.original_action_hash.get_raw_39(),
        )
            .cmp(&(
                a.summary.started_at,
                a.meta.original_action_hash.get_raw_39(),
            ))
    });
}
