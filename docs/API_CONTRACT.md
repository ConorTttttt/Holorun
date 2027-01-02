# TrailMesh API contract (v1)

Status: **binding** for all agents. Owner: lead architect. Changes are made by the lead
only, announced to every agent, and recorded in the changelog at the bottom.

Sources of truth (must stay in sync):

| Layer | File |
|---|---|
| Integrity entry/link types | `dnas/trailmesh/zomes/integrity/trailmesh_integrity/src/{lib,types,activity,profile,social,club}.rs` |
| Zome-call DTOs | `crates/trailmesh_api/src/lib.rs` |
| TypeScript wire types | `src/holochain/contract.ts` (Agent 5; mirrors the two above) |

## 1. Network topology

| Item | Value |
|---|---|
| hApp id (installed_app_id) | `trailmesh` |
| hApp bundle | `workdir/trailmesh.happ` (from `happ/happ.yaml`) |
| DNA role name | `trailmesh` |
| DNA name | `trailmesh` (bundle `workdir/trailmesh.dna`, from `dnas/trailmesh/dna.yaml`) |
| Integrity zome | `trailmesh_integrity` (single integrity zome: every entry + link type) |
| Coordinator zomes | `activities`, `profiles`, `social`, `clubs` (each depends on `trailmesh_integrity`) |
| Network seed | set at install time by the launcher; all agents of one dev network share it |

## 2. Encoding rules

- Wire format: MessagePack via `@holochain/client` 0.21.2. Struct fields are **snake_case**.
  Unit enums are **snake_case strings** (`"road_cycling"`, `"public"`).
- Hashes cross the wire as raw 39-byte `Uint8Array` (`ActionHash`, `EntryHash`, `AgentPubKey`).
  The frontend converts with `encodeHashToBase64` / `decodeHashFromBase64` into the branded
  `ActionHashB64`, `EntryHashB64`, `AgentPubKeyB64` strings (prefix `u`). No other hash
  formats exist in Network Mode. **Never fabricate hashes.**
- Timestamps: Rust `Timestamp` = i64 **microseconds** since the Unix epoch.
  Frontend = **milliseconds**. `ms = Math.floor(us / 1000)`; `us = ms * 1000`.
- Units: metres, metres/second, seconds, bpm, watts, rpm. Routes are `[lng, lat]`.
- `Option<T>` ↔ `T | null` on output; the frontend sends `null` (or omits) for `None`.
- `f64` fields accept integer-valued numbers from JS.

## 3. Entry types (`trailmesh_integrity::EntryTypes`, order is DNA-hash relevant)

| # | Entry type | Visibility | Content |
|---|---|---|---|
| 0 | `PublicActivity { summary: ActivitySummary }` | public | sanitised, explicitly confirmed summary |
| 1 | `PrivateActivity { summary, visibility: RestrictedVisibility, club_hash }` | **private** | owner-only summary (`private`, and fail-closed `followers`/`club`) |
| 2 | `AthleteProfile { display_name, bio, location?, avatar_url?, favourite_sports }` | public | |
| 3 | `ProfilePreferences { unit_preference, weekly_distance_goal_km, weekly_goals_by_sport? }` | **private** | |
| 4 | `Comment { activity_hash, body }` | public | |
| 5 | `Club { name, description, location, sport }` | public | |

`ActivitySummary` fields: `title, description, activity_type, started_at (Timestamp),
distance_metres, moving_time_sec, elapsed_time_sec, elevation_gain_metres, avg_speed_mps,
max_speed_mps, avg_heart_rate_bpm?, avg_power_watts?, avg_cadence_rpm?, route?
(PublicRoute { segments: [[lng,lat]...]... }), elevation_profile: f64[], source_device?,
edited_totals, hide_biometrics, hide_map`.

Never in any entry: raw GPS samples, per-sample HR/power/cadence, original files, file names,
privacy-zone coordinates, vault salts/keys/passphrases.

## 4. Link types (`trailmesh_integrity::LinkTypes`, order is DNA-hash relevant)

| Link type | Base | Target | Tag | Created/deleted by |
|---|---|---|---|---|
| `AgentToPublicActivities` | author agent | PublicActivity create | `ActivityIndexTag` | author |
| `ActivityDayBucket` | `Path("tm.activity_day.<days since epoch of started_at>")` | PublicActivity create | `ActivityIndexTag` | author |
| `AgentToProfile` | author agent | AthleteProfile create | empty | author (no delete) |
| `ProfileDirectory` | `Path("tm.profile_shard.<0..15>")` (last byte of agent core % 16) | author agent | empty | author (no delete) |
| `FollowerToFollowing` | follower (= author) | followed agent | empty | follower |
| `FollowingToFollower` | followed agent | follower (= author) | empty | follower |
| `ActivityToKudos` | PublicActivity create | giver (= author) | empty | giver |
| `ActivityToComments` | PublicActivity create | Comment create | empty | commenter |
| `ClubDirectory` | `Path("tm.club_shard.<0..15>")` (last byte of club hash core % 16) | Club create | empty | club creator |
| `ClubToMembers` | Club create | member (= author) | empty | member |
| `AgentToClubs` | member (= author) | Club create | empty | member |

`ActivityIndexTag` = 10 bytes `[1][activity_type code 1..9][started_at µs i64 BE]`
(`types.rs`). It allows sport/date filtering from links alone.

Validation of activity index links (v1.1): the tag must decode; the agent link base must be
the link author; the day-bucket base must equal `activity_day_bucket_hash(tag.started_at)`;
the target must be a `PublicActivity` **Create** authored by the link author (action metadata
only). The tag is **not** compared with entry content, because re-indexing after an update
(new `started_at`/`activity_type`) targets the original Create whose entry holds the old values.
Readers therefore verify each resolved record against its tag (public, same author, tag equals
the latest `activity_type`/`started_at`) and skip stale index entries.

No link ever points at, or is based on, a **private** entry.

## 5. Record identity and version resolution

- Identity = **original Create action hash**. All updates use
  `update_entry(original_action_hash, …)` (validation rejects updates whose
  `original_action_address` is itself an Update).
- Latest version = the Update (or the Create when none) with the greatest
  `(action timestamp, action hash bytes)`; this total order is deterministic for every peer.
  Only the author may update, so concurrent revisions only arise from the same agent
  (e.g. two devices/tabs); the rule above resolves them identically everywhere.
- Optimistic concurrency: `update_*` inputs carry `previous_action_hash`; if it is not the
  currently resolved latest → `TM_ERR:STALE_UPDATE`.
- A record with any valid Delete is treated as deleted (excluded from lists/feeds,
  `get_*` returns `null`).
- `RecordMeta` is computed from actions only: `author` = Create author, `created_at` =
  Create timestamp, `updated_at` = latest Update timestamp.

## 6. Visibility model (activities)

| Requested | Stored as | Network exposure | `sharing_status` |
|---|---|---|---|
| `public` (+ `confirm_public: true`) | `PublicActivity` + 2 index links | content public | `published` |
| `private` | `PrivateActivity` (private entry) | action metadata only | `private` |
| `followers` | `PrivateActivity` (`visibility: followers`) | action metadata only | `restricted_unavailable` |
| `club` | `PrivateActivity` (`visibility: club`) | action metadata only | `restricted_unavailable` |

`followers`/`club` content is never published by these zomes. For `followers`, the UI reports
`shared_followers` instead when the separate `sharing` role holds an encrypted copy for approved
followers (`docs/PRIVATE_SHARING.md`, functions in `SHARING_CALLABLE_FUNCTIONS`); `club` always
fails closed. `create_activity`/`update_activity` with `public` and
`confirm_public: false` → `TM_ERR:CONFIRMATION_REQUIRED`.

Changing the visibility class (public ↔ non-public) deletes the old record (withdrawing its
discovery links) and creates a new one; `UpdateActivityOutput.replaced_original_action_hash`
reports the old identity. Peers that already received a public record may retain it.

## 7. Coordinator functions

All functions return `ExternResult<T>`. "Bounded" limits are enforced server-side
(input outside range → `TM_ERR:INVALID_INPUT`).

### `activities` (Agent 2)

| Function | Input | Output | Notes |
|---|---|---|---|
| `create_activity` | `CreateActivityInput` | `ActivityRecord` | validates summary; public → entry + `AgentToPublicActivities` + `ActivityDayBucket` |
| `get_activity` | `GetActivityInput` | `Option<ActivityRecord>` | own private records from source chain; public via `get_details` with strategy |
| `get_activity_history` | `ActionHash` (original) | `Vec<ActivityRecord>` | every version, oldest first; `[]` for unknown, deleted, or others' private records |
| `update_activity` | `UpdateActivityInput` | `UpdateActivityOutput` | author only; stale check; class change = replace |
| `delete_activity` | `ActionHash` (original) | `()` | author only (`NOT_AUTHOR`; unknown → `NOT_FOUND`); deletes entry and its index links; deleting an already-deleted record is a no-op |
| `list_my_activities` | `ListMyActivitiesInput` | `Vec<ActivityRecord>` | source-chain query (public + private), newest `started_at` first |
| `list_activities_by_author` | `ListByAuthorInput` | `Vec<ActivityRecord>` | public only, via `AgentToPublicActivities` |
| `list_recent_public_activities` | `DiscoveryInput` | `ActivityPage` | walks day buckets backwards, max 60 days, limit ≤ 100 |

### `profiles` (Agent 3)

| Function | Input | Output | Notes |
|---|---|---|---|
| `get_my_profile` | `()` | `Option<ProfileRecord>` | includes `preferences` |
| `upsert_profile` | `UpsertProfileInput` | `ProfileRecord` | creates or updates own profile + private preferences |
| `get_profile` | `GetProfileInput` | `Option<ProfileRecord>` | `preferences` only for self |
| `get_profiles` | `Vec<AgentPubKey>` (≤ 100) | `Vec<ProfileRecord>` | missing profiles omitted |
| `list_profiles` | `ListProfilesInput` | `Vec<ProfileRecord>` | walks 16 shards |

### `social` (Agent 3)

| Function | Input | Output | Notes |
|---|---|---|---|
| `follow` | `AgentPubKey` | `()` | idempotent; self → `TM_ERR:SELF_FOLLOW` |
| `unfollow` | `AgentPubKey` | `()` | deletes caller's own follow links (both directions) |
| `get_following` | `AgentPubKey` | `Vec<AgentPubKey>` | deduped |
| `get_followers` | `AgentPubKey` | `Vec<AgentPubKey>` | deduped |
| `add_kudos` | `ActionHash` (activity) | `Vec<KudosInfo>` | idempotent; target must be a live PublicActivity |
| `remove_kudos` | `ActionHash` | `Vec<KudosInfo>` | deletes caller's own kudos links |
| `get_kudos` | `ActionHash` | `Vec<KudosInfo>` | one per giver |
| `add_comment` | `AddCommentInput` | `CommentRecord` | body 1..=2000 bytes (trimmed) |
| `list_comments` | `ActionHash` | `Vec<CommentRecord>` | oldest first, deleted excluded |
| `delete_comment` | `ActionHash` (comment) | `()` | comment author only |
| `get_social_summaries` | `Vec<ActionHash>` (≤ 100) | `Vec<SocialSummary>` | batch for feeds |
| `get_following_feed` | `FeedInput` | `Vec<ActivityRecord>` | public activities of followed agents + own public; calls `activities.list_activities_by_author` |

### `clubs` (Agent 3)

| Function | Input | Output | Notes |
|---|---|---|---|
| `create_club` | `Club` | `ClubRecord` | creator auto-joins |
| `update_club` | `UpdateClubInput` | `ClubRecord` | creator only |
| `get_club` | `ActionHash` | `Option<ClubRecord>` | |
| `list_clubs` | `ListClubsInput` | `Vec<ClubRecord>` | walks 16 shards |
| `join_club` / `leave_club` | `ActionHash` | `ClubRecord` | self only, idempotent |
| `list_club_members` | `ActionHash` | `Vec<AgentPubKey>` | deduped |
| `list_my_clubs` | `()` | `Vec<ClubRecord>` | |
| `get_club_feed` | `ClubFeedInput` | `Vec<ActivityRecord>` | members' **public** activities only (≤ 100 members scanned) |

No `delete_club` function in v1 (validation permits creator deletes for a future release).
`leave_club` on a deleted club removes the caller's membership links, then returns `NOT_FOUND`.
Scan bounds: following feed = self + ≤ 200 followed agents; ≤ 500 comment links per activity.

The exhaustive callable list is `trailmesh_api::UI_CALLABLE_FUNCTIONS`; the dev launcher grants
a signing capability for exactly these functions.

## 8. Errors

- Coordinator: `wasm_error!(WasmErrorInner::Guest("TM_ERR:<CODE>: <message>"))`.
- Validation: `ValidateCallbackResult::Invalid("TM_INVALID:<CODE>: <message>")`.
- Messages never include entry content, coordinates, keys or secrets.
- Out-of-range `limit` → `INVALID_INPUT`; batch inputs over 100 items (`get_profiles`,
  `get_social_summaries`) → `LIMIT_EXCEEDED`.
- Codes: `NOT_FOUND`, `NOT_AUTHOR`, `STALE_UPDATE`, `CONFIRMATION_REQUIRED`, `INVALID_INPUT`,
  `SELF_FOLLOW`, `TARGET_NOT_PUBLIC`, `LIMIT_EXCEEDED`, `INTERNAL`; validation codes are
  free-form upper-snake.
- Frontend (`src/holochain/errors.ts`) maps errors to `TrailMeshNetworkError { code }`;
  unknown conductor errors become `CONDUCTOR_ERROR` with a generic message — raw conductor
  strings (which can contain capability secrets) are never displayed or logged.

## 9. Signals

`post_commit` in each coordinator emits `TrailMeshSignal::LocalChange { zome, kind,
action_hash }` (`{"type":"local_change",...}`) for each committed action. Hashes only.
The frontend turns these into `RepositoryEvent`s. No remote signals in v1.

## 10. Pagination and bounds

- Discovery: day buckets keyed by `started_at`; `list_recent_public_activities` scans at most
  `max_days` (≤ 60) buckets backwards from `before`, returns ≤ `limit` (≤ 100) items sorted by
  `started_at` desc, and `next_before` to continue: the `started_at` of the last examined
  candidate when the call stopped early (limit or resolution budget of 2×limit+20), otherwise
  00:00 UTC of the oldest scanned day; `None` only at the Unix epoch. Clients stop paging on
  their own (e.g. after N consecutive empty pages or a date horizon). Known limitation: items
  sharing the exact `started_at` microsecond of the page boundary can be skipped.
- Author lists: links filtered by tag (`before`, `activity_type`) before any entry fetch.
- Directory reads (profiles, clubs): 16 shards, hard limit ≤ 200.

## Changelog

- 2026-12-30 (client only, no wire-format or DNA change): `PublishOptions.shareBodyStats`.
  Without it, an activity that becomes public is sent with `hide_biometrics: true` and no
  heart rate, power or cadence averages. The same holds for a copy shared with followers.
- v1 (2026-12-11): initial contract.
- v1.2 (2026-12-11): error-code bounds (§8), club edge behaviour and scan bounds (§7).
- v1.1 (2026-12-11): index-link tag validation rule (§4), `next_before` semantics (§10),
  activity edge behaviour (§7). No wire-format change.
