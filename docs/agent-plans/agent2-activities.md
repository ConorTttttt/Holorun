# Agent 2 (activity engine) plan

Scope: validation bodies in `integrity/trailmesh_integrity/src/activity.rs`; crate
`coordinator/activities/`. DNA-hash tripwire: activity.rs changes change the DNA hash.

## Integrity (activity.rs)
1. `validate_activity_summary`: string sizes (title trimmed 1..=120 B, description, source_device),
   numeric fields finite/>=0/<=MAX_*, optional biometrics, route limits + `valid_lng_lat`,
   elevation profile size/finite/abs bound, hide_map / hide_biometrics consistency.
   Messages never echo values. Private helpers + `#[cfg(test)]` native unit tests.
2. Create public: summary + `SerializedBytes::try_from(entry)` size <= MAX_ACTIVITY_ENTRY_BYTES.
3. Update public/private: `must_get_action(original)` must be a Create (not Update) of the same
   unit type, updater == original author; public also summary + size.
4. Delete: original must be a Create; deleter == original author.
5. Links: target = PublicActivity Create (via `must_get_action`, action metadata only) authored by
   the link author; tag decodes as `ActivityIndexTag`; agent link base == author; day-bucket base ==
   `activity_day_bucket_hash(tag.started_at)`. Tag is NOT compared with the Create's entry content,
   because re-indexing after an update (new started_at/type) targets the original Create whose
   entry still holds the old values (see report). Delete link: only the link creator.

## Coordinator (activities)
- Own records: `query` (activity entry types + Delete actions; includes scratch) -> in-memory index.
- Others' public records: `get_details(original, GetOptions::from(strategy))`, filter updates/deletes
  by Create author, latest = max (timestamp, action-hash raw bytes), then `get` latest entry.
- create/update/delete per API_CONTRACT §5-§7; class change = create new + delete old (+links).
- Index link maintenance: delete own links whose target == original from agent base and from the
  day buckets named by those links' tags + the latest summary's day.
- Lists: tag-first filtering, dedupe by original hash, verify resolved summary matches tag
  (stale index entries skipped), bounded resolution budget.
- `next_before`: started_at of the last examined candidate when stopped early (limit/budget);
  otherwise start of the oldest scanned day.
- `post_commit` emits `LocalChange` signals (hashes only). Errors `TM_ERR:<CODE>: msg`.

## Checks
cargo check / clippy (wasm32) on both crates, cargo fmt, `cargo test -p trailmesh_integrity`.
