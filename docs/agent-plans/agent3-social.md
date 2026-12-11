# Agent 3 (social) plan: profiles, social, clubs

Scope: validation bodies in integrity `profile.rs`, `social.rs`, `club.rs` (struct definitions
and signatures unchanged); coordinators `profiles`, `social`, `clubs`.

## Integrity (DNA-hash tripwire: these bodies change the DNA hash)
- Pure field validators (`validate_profile_fields`, `validate_preferences_fields`,
  `validate_club_fields`, comment body) with native `#[cfg(test)]` tests. Byte limits are
  checked on trimmed UTF-8 bytes; messages never echo values.
- Authorship from `action.author()` only. Updates: author == original author, original is a
  Create of the same unit type (`crate::is_create_of`). Profile/preferences delete forbidden.
- Link rules exactly as API_CONTRACT §4; every social/club link delete: deleter == creator.
- Only `must_get_action` (public metadata) for references, plus `must_get_entry` on PUBLIC
  Comment entries for the `ActivityToComments` activity-hash check. Never private content.

## Coordinators
- Shared pattern per zome (small duplicated helper module, no new crate): `tm_err(code,msg)`,
  limit checks, `resolve_latest` (original Create + `get_details` updates; latest = max
  (timestamp, hash bytes); deleted if any delete), `RecordMeta` from actions only.
- profiles: own profile via `AgentToProfile` (earliest link authored by agent, pointing at a
  Create by agent); own preferences via source-chain `query` (latest Create/Update of
  ProfilePreferences). Links created on first creation only. 16-shard `list_profiles`.
- social: follow links live on the follower's chain (both directions authored by follower;
  `FollowingToFollower` is stored at the followed agent's base authority, not on their
  chain). Reads dedupe (author,target) and drop links whose creator is not the follower.
  Kudos dedupe by giver (earliest link). Comments: entry + link; listing filters deleted
  comments and mismatched creators. Feed: local cross-zome call to
  `activities.list_activities_by_author`; followings scanned <= 200, merged, deduped by
  original hash, sorted `started_at` desc.
- clubs: create (+ directory, member, agent-to-club links), creator-only update with stale
  check, 16-shard list, idempotent join/leave, deduped members, member feed (<= 100 members).
- `post_commit` emits `LocalChange { zome, kind, action_hash }` only.

## Evaluation: cloned DNAs / separate networks for future private clubs
- Option: each private club = a clone cell of a `trailmesh_club` DNA with the club id (and a
  random secret) as network seed / DNA property. Members install the clone; only peers that
  know the seed join that network, so club content is not gossiped to the public DHT.
- A separate DNA is NOT automatically confidential: anyone who learns the seed/properties
  can join (open membrane) and read everything. Confidentiality needs a membrane proof
  (e.g. invite signed by the club creator/admins, checked in `genesis_self_check` and
  `validate_agent_joining`) and members' discretion; validation cannot stop a member from
  copying data elsewhere.
- Removal cannot erase data a removed member already received; warrants/blocks only stop
  future gossip. Content keys would need rotation (new clone/network) after removal, and
  old content stays readable to the removed member.
- Costs: one extra cell per club (conductor resources, separate gossip), invite/key
  distribution UX, cross-cell calls for aggregated feeds, DNA versioning per clone,
  metadata (who joins which network) visible to peers in that network and to bootstrap/relay.
- Alternative (encrypted entries on the main DHT with per-club keys) leaks action metadata
  and still cannot revoke past access. Recommendation: clone cells + invite-based membrane
  for a later release; keep `club` visibility fail-closed until then (current behaviour).
