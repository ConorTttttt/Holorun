# Private sharing

Status: **connected to the app in Network Mode, 2026-12-30. Not security-reviewed.** It is in
scope for v1.0, and needs an outside security review before anyone relies on it. `club`
activities still fail closed. Local Demo Mode has no private sharing.

`dnas/sharing` is a second DNA beside `trailmesh`, so it leaves the TrailMesh DNA hash alone. The hApp ships it as the role `sharing`.

## Protocol
1. Each athlete publishes an X25519 `SharingKey`. The secret half stays in Lair.
2. A follower publishes an `AccessRequest` holding a random mailbox number that only the owner
   can open.
3. Approving seals every audience key so far to the follower, in a `KeyEnvelope` slot whose code
   is `SHA-256(domain, mailbox, owner, epoch)`. Only those two can tell whose slot it is. Slots
   are padded to multiples of 32 and sorted by code.
4. Content is padded to 1, 4, 16 or 72 KiB and encrypted with the current audience key as a
   `SealedRecord`. The owner and epoch are inside, so a copied ciphertext is rejected.
5. Removing a follower creates the next audience key and seals it to everyone who remains, in one
   atomic zome call.

Own state (approvals, removals, mailboxes, key references) is one private entry type,
`PrivateNote`. Entry types and entry hashes of private entries are public, so separate types would
announce each block, and unsalted content could be confirmed by guessing.

6. `SharingSettings` says publicly that an athlete takes requests, and whether their profile is
   private, so that apps send a request instead of a public follow.

## In the app
- **Followers-only activity:** the normal private entry in `trailmesh`, plus a sealed copy of the
  same sanitised summary. Status `shared_followers` appears only when the sealed copy exists. If
  sharing is off or sealing fails, it stays private (`restricted_unavailable`), never public.
- The user confirms what followers receive, as for public activities. The privacy guard runs on the
  readable summary before it is encoded, because it cannot look inside the encoded bytes.
- **Private profile:** the full profile is sealed first, and only then is the public one replaced
  by the name alone. Every step can be repeated after a failure. New public activities are refused
  while the profile is private. If the setting cannot be read, nothing is saved.
- Withdrawing comes before deleting or changing visibility, so a failure can only leave an
  activity shared with fewer people.
- Opened content is rebuilt field by field with the public limits (`src/holochain/sealedContent.ts`).
  Anything out of bounds is dropped.
- The browser gets a second capability, for the sharing cell and `SHARING_CALLABLE_FUNCTIONS` only.

## Limits
- A removed follower keeps old keys and can open every earlier record, including ones they never read.
- Public metadata: who asked whom, that a profile is private, when each record or profile was
  published, replaced or withdrawn, when keys changed, rounded sizes and rounded audience size. The timing of a key change can hint at a block.
- Followers can leak content or keys. New accounts are free, so requests can be flooded.
- There is no key backup, multi-device support or post-quantum protection. Lair has no call to
  delete a replaced key.
- A private profile hides only later profile versions and followers-only activities. Older public
  versions, public activities, clubs, kudos, comments and public follows stay visible.
- Approving gives access to all earlier sealed records. A removed follower is not told, and their
  app keeps showing "Following" with the old posts.
- Peers cannot check encrypted content. Clients must validate it after opening.

## Holochain 0.7.2 behaviour to know
Opening a box with the wrong key aborts the whole zome call instead of returning `None`
(`x_25519_x_salsa20_poly1305_decrypt`, `x_salsa20_poly1305_shared_secret_ingest`). Never try
slots in a loop, and open each request in its own call.

## Tests
`TM_SWEETTEST_FILTER=sharing bash scripts/test-holochain.sh` also runs the suite's other stages.
The scenarios are in `tests/sweettest/tests/sharing.rs`: three conductors, each with its own
keystore. The `probe` cargo feature adds raw calls for tests only; never pack a build that has it.

The app side is covered by `tests/unit/repositories/privateSharing.test.ts` and
`tests/unit/holochain/sealedContent.test.ts`, S13 in `tests/multi-agent/network.test.ts` (three real
processes, plus a disk scan for readable content) and the browser test in `tests/e2e/`.

## Not built yet
Club sharing, a backup of the sharing keys and multi-device support.

## Blocking
Blocking an athlete in the app removes them from the approved followers (which changes the key),
unfollows them and takes back any request to follow them. New requests from them are not shown while
the block lasts. As with any removal, they keep what they could already open. The block list itself
is never sent to the network (it is part of the backup file), and unblocking does not approve them
again. Blocks that come back with a restored backup do the same, and the restore says so when someone
could not be removed.

A removed or blocked follower is not told. Because they still hold the older key, their app keeps
showing "Following", also after they ask again.
