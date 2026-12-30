# Private sharing (prototype)

Status: **prototype, 2026-12-30**. Not connected to the app, not packed into the hApp and not
security-reviewed. `followers` and `club` activities still fail closed. Private sharing is in
scope for v1.0, and needs an outside security review before anyone relies on it.

`dnas/sharing` is a second DNA beside `trailmesh`, so it leaves the TrailMesh DNA hash alone.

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

## Limits
- A removed follower keeps old keys and can open every earlier record, including ones they never read.
- Public metadata: who asked whom, when records and keys were published, rounded sizes and rounded
  audience size. The timing of a key change can hint at a block.
- Followers can leak content or keys. New accounts are free, so requests can be flooded.
- There is no key backup, multi-device support or post-quantum protection. Lair has no call to
  delete a replaced key.
- Peers cannot check encrypted content. Clients must validate it after opening.

## Holochain 0.7.2 behaviour to know
Opening a box with the wrong key aborts the whole zome call instead of returning `None`
(`x_25519_x_salsa20_poly1305_decrypt`, `x_salsa20_poly1305_shared_secret_ingest`). Never try
slots in a loop, and open each request in its own call.

## Tests
`TM_SWEETTEST_FILTER=sharing bash scripts/test-holochain.sh` also runs the suite's other stages.
The scenarios are in `tests/sweettest/tests/sharing.rs`: three conductors, each with its own
keystore. The `probe` cargo feature adds raw calls for tests only; never pack a build that has it.

## Not built yet
Connecting it to the app and the privacy-zone sanitiser, requests and follower screens, packaging
as a second role in the hApp, backup, and `CLAUDE.md` privacy rule 2, which must allow sealed records.
