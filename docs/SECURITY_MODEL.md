# TrailMesh security and privacy model

Owner: Agent 4 (privacy, cryptography, security). Status: release v1 (2026-12-11).
Related: `docs/API_CONTRACT.md` (§3 entries, §6 visibility), `CLAUDE.md` (privacy rules),
`docs/agent-plans/agent4-privacy.md` (exported API).

TrailMesh replaces a central fitness service with Holochain: each athlete's data lives on
their own source chain and device; shared data is replicated by peers on a DHT. There is no
operator who can delete, moderate or recover data. This document states what is protected,
from whom, by which mechanism, and what is **not** protected.

## 1. Threat model

| Adversary | Capabilities | In scope? |
|---|---|---|
| Honest-but-curious peer | Runs a normal conductor in the same network (anyone holding the network seed — the membrane is open). Reads every public entry/link, all action metadata it is an authority for, and keeps copies forever. | Yes — primary adversary for privacy. |
| Malicious peer | Modified conductor/zome client: crafts arbitrary actions signed with its own key, spams links, withholds or serves stale data, refuses validation. Cannot forge another agent's signature. | Yes — integrity validation is the defence. |
| Network observer | Sees traffic between peers/bootstrap/relay (IP addresses, timing, volume). Peer traffic is encrypted end-to-end by the kitsune2/iroh QUIC transport; the dev relay hop itself is plaintext HTTP on loopback (`relayAllowPlainText`, `scripts/lib/dev-runtime.ts:285-288`). | Partially — content is encrypted in transit; metadata (who talks to whom, when) is not hidden. |
| Local attacker with disk access | Reads the browser profile (IndexedDB) and conductor data directory (source chain DB, Lair keystore) while the app is not running. | Partially — vault encryption protects telemetry and zones if enabled; source chain and keystore protection depend on the conductor/OS. |
| Malicious web content in the same browser | Other origins: cannot read TrailMesh IndexedDB or call the session broker (Host/Origin/custom-header checks). Script injected **into the TrailMesh origin** (XSS, malicious dependency): full access. | Cross-origin: yes. Same-origin script: **no protection** (see §12 finding M3). |
| Third-party services contacted by the UI | Map tile server (OpenFreeMap, only after the user turns online maps on), avatar image hosts chosen by other users. Learn IP, timing and viewed map areas. | Documented residual risk (§12 M1, M4). |
| Compromised developer machine / same OS user | Can talk to loopback admin ports. | Out of scope (dev trust assumption, `scripts/vite-plugin-trailmesh-session.ts:30-45`). |

## 2. Data classification

| Data class | Storage location | Network exposure | Mechanism |
|---|---|---|---|
| Public activity summaries | Author source chain + DHT (`PublicActivity`, 2 index links) | Content **public** to every network member, forever (copies cannot be recalled) | Explicit confirmation (`confirm_public`, `TM_ERR:CONFIRMATION_REQUIRED`); `buildPublicationPayload` strips/masks; integrity validation of fields and authorship |
| Private summaries | Author source chain only (`PrivateActivity`, private entry) | Content not published; **action metadata public** (see §4) | Private entry type; no links ever point at it |
| Followers-only | As private summary (`visibility: followers`), plus an encrypted copy in the `sharing` network when that is on | Ciphertext, rounded size and timing public; content readable by approved followers, also after removal | Explicit confirmation (`confirmFollowers`); same sanitiser and guard before encryption; **fails closed** (§9) |
| Full profile while private | Encrypted copy in the `sharing` network; public profile holds the name only | As above; earlier public versions cannot be recalled | Sealed before the public one is overwritten; nothing is saved if the setting cannot be read |
| Club-only | As private summary (`visibility: club`, `club_hash`) | Same as private. Never published | **Fails closed** (§9) |
| Raw GPS tracks | Device-local Personal Data Vault (IndexedDB `trailmesh_net_vault_v1::…`) | None | Never in entries/links/signals/logs (`assertSafeOutgoingPayload`); optional AES-GCM at rest |
| Heart-rate samples | Vault (inside `rawGpsTrack` points) | None (only the optional aggregate `avg_heart_rate_bpm` is in summaries) | As raw GPS; the aggregate is removed from public summaries by default (§6) |
| Averages hidden from a public summary (HR, power, cadence) | Vault (`bodyStats` store); encrypted at rest when vault encryption is enabled | None | Shown to their owner on this device only; clearing the browser's site data erases them |
| Power samples | Vault | None (optional aggregate only) | As above |
| Cadence samples | Vault | None (optional aggregate only) | As above |
| Training settings (max/resting heart rate, threshold power) | Vault (`meta` row); encrypted at rest when vault encryption is enabled | None | Not in any entry or profile; outgoing guard rejects the keys. Zones and training load are computed in memory and never stored |
| Planned workouts (sport, dates, repeat rule, target, note) | Vault (`meta` row); encrypted at rest when vault encryption is enabled | None | Outgoing guard rejects the keys. Whether a plan was done is computed in memory; only ticks and skips set by hand are stored |
| Original imported files | Not stored; only `originalFileName`/`originalFileFormat` in the vault | None | Parsed in memory; file names never leave the vault |
| Privacy-zone coordinates | Vault (`zones` store); encrypted at rest when vault encryption is enabled | None. Indirectly, the *shape* of masked gaps in public routes (§6) | Masking before publication; outgoing guard rejects `trueLat`/`maskedCenter*`/`privacyZones` keys |
| Private profile preferences | Author source chain (`ProfilePreferences`, private entry) | Content not published; action metadata public | Private entry type |
| Muted and blocked athletes | Device-local IndexedDB `trailmesh_hidden_athletes_v1::…`, unencrypted | None (the unfollow that goes with a block is public) | Never passed to a zome call (§8a) |
| Encryption keys | Browser memory only (non-extractable `CryptoKey`) | None | Never persisted; dropped on `lock()`/`close()`/reload |
| Vault credentials (passphrase, salt, verifier) | Passphrase: nowhere (typed by user). Salt + verifier + iteration count: vault `meta` row | None | Outgoing guard rejects `passphrase`/`salt*`/`verifier*`/`cipherB64`; export never includes them |
| Agent signing keys (Ed25519) | Conductor's Lair keystore | Public key public; private key never leaves Lair | Lair; dev keystore passphrase is random per run and passed on stdin only |
| Zome-call signing key + cap secret (UI session) | Browser memory only | Sent only to the local conductor | Assigned capability grant for listed functions (§5) |

## 3. DHT visibility

- **Public entries** (`PublicActivity`, `AthleteProfile`, `Comment`, `Club`) and **all links**
  are readable by every agent in the network (anyone with the network seed; open membrane,
  `lib.rs:77-82`). Authorities and readers retain copies indefinitely.
- **Private entries hide content, not activity.** For `PrivateActivity` and
  `ProfilePreferences` the following is public through the author's agent activity and the
  `StoreRecord` op: author key, action type (Create/Update/Delete), entry *type*
  (so "private activity" vs "preferences" is visible), entry hash, action timestamp,
  sequence number, previous-action hash, update/delete targets, and approximate size
  class. Consequences: peers can see *that* and *when* you logged a private activity, how
  often you edit it, and when you changed visibility class (delete + new create).
  Entry hashes are of the private content; a peer who can guess the exact content could
  confirm it (low practical risk: summaries contain many floats).
- **Signals** carry hashes only (`API_CONTRACT.md` §9) and are local in v1.

## 4. Source-chain metadata exposure

Every action is signed and timestamped. Even with private activities, the action timeline
reveals routine (e.g. a Create every weekday at ~06:00 after a morning run), app usage and
time zone. Public summaries additionally reveal `started_at`, durations and totals. Kudos,
follows, comments and club memberships are public links naming both parties. None of this
can be hidden in v1; users are told that "private" means *content* privacy.

## 5. Authentication and authorization

- **Admin interface**: loopback only, `allowed_origins` = a non-URL string
  (`trailmesh-dev-launcher`) that browsers cannot send; used only by Node-side tooling
  (`scripts/lib/dev-runtime.ts:271-273`, `scripts/lib/network.ts:31-33`). Never reached by
  browser code.
- **App interface**: attached per exact UI origin (`ensureAppInterface`, refuses `*` and
  lists: `scripts/lib/session.ts:58-65`). Browsers enforce Origin, so other web origins
  cannot open it.
- **App authentication tokens**: single-use, 30 s expiry (`scripts/lib/session.ts:88-100`).
- **Zome-call capability**: the browser generates an Ed25519 signing key pair in memory;
  the broker grants an **assigned** capability (`secret` + `assignees: [signingKey]`) for
  exactly `UI_CALLABLE_FUNCTIONS` (`scripts/lib/session.ts:67-86`). Every zome call is signed
  with that key and carries the secret; the conductor checks signature, assignee, secret and
  function list. The secret and key live in memory only (`src/holochain/session.ts:19-23`).
- **Session broker** (`scripts/vite-plugin-trailmesh-session.ts`): loopback peers only,
  `Host` must be the dev server's loopback host:port (DNS-rebinding defence), `Origin` must
  equal the dev origin, POST requires `X-TrailMesh-Session: 1` + JSON (forces a CORS
  preflight cross-site), rate limit 20/min, never echoes conductor errors.
- **Agent selection** in dev is a convenience, not authentication. A packaged app must keep
  credentials in a native shell (see `docs/DEVELOPMENT_SETUP.md`).
- **Integrity validation** derives ownership from the signing action author, never from
  payload fields (activity/profile/club updates and deletes: author == original author and
  the original is a Create of the same type; links: base/target must be the author where
  applicable). UI filtering is not access control.
- **Error hygiene**: conductor errors can contain capability secrets; they are mapped to
  typed codes (`src/holochain/errors.ts`) and the broker returns codes only.
  `redactForLog()` (`src/privacy/outgoingGuard.ts`) must wrap anything logged.

## 5a. The mobile app (`src-tauri/`)

- **No dev broker, no admin interface.** The conductor runs inside the app process. The only port
  it opens is one app interface on `127.0.0.1`. It accepts the app page's exact origin and a
  single-use token that expires after 30 s. Another app on the phone can reach the port but has no
  token.
- **Signing stays native.** The page asks `sign_zome_call` to sign; Rust refuses any function that
  is not in `UI_CALLABLE_FUNCTIONS` (main network) or `SHARING_CALLABLE_FUNCTIONS` (sharing network),
  picks the network itself, and signs with the agent key in Lair. The page never holds a
  signing key or capability secret, and no grants are written to the source chain. Script injected
  into the page can still call the UI functions while the app is open (as in the browser).
- **Keystore secret.** 32 random bytes, encrypted with an AES-256-GCM key that the Android Keystore
  does not export. Only Rust can request it: the page has no permission for that command. If it
  cannot be decrypted the app stops with an error and never replaces it, because that would destroy
  the identity.
- **No keystore file lock.** Lair normally locks its store so that two programs cannot write it. Rust
  has no file locks on Android, so the app opens the store without one
  (`src-tauri/runtime/src/keystore.rs`). Only this app can open its private folder, and it runs as one
  process with one conductor.
- **Backups are off** (`allowBackup`, data extraction rules), so private data is not copied to a
  cloud account. The cost: losing the phone loses the identity and everything not exported.
- **Recordings** are raw GPS. The log is a plain file in the app's private no-backup folder,
  protected by Android's app isolation and storage encryption but **not** by the vault passphrase. It
  is deleted after saving or on request. The activity says "TrailMesh phone app", not the phone
  model.
- **Servers.** With none configured the app points Holochain at a closed loopback port, so it does not
  fall back to public servers. Server URLs must be `https://`; plain HTTP is accepted only for this
  device and an emulator's host computer.
- **Test APKs are debug builds**: a computer the phone trusts over USB can inspect the page and read
  the app's files. Use them with data you can afford to show.

## 6. GPS privacy

### Mechanism (`src/domain/privacyZones.ts`, `src/privacy/publication.ts`)
1. A zone stores the TRUE location, radius `r` (200–2000 m) and a masked centre shifted
   20–55 % of `r` in a random bearing (unchanged, backward-compatible zone format).
2. **Fix (v1):** points are removed within the *effective* radius
   `R = max(1.55·r, r + actualShift)·1.005 + 5 m` around the **masked** centre. By the triangle
   inequality the full disk of radius `r` around the TRUE location is always removed. The
   previous scheme masked only `r` around the masked centre, guaranteeing just `0.45·r`
   around the true point (a point 0.9·r from home on the far side was published; unit test
   "covers the worst-case shift"). `R` uses the maximum shift, not the actual one, so the gap
   radius does not reveal the offset. The 5 m + 0.5 % margin covers 5-dp rounding and the
   planar chord approximation.
3. **No reconstruction through connecting lines:** the route is split into disconnected
   segments where a point is masked, where the straight line between two retained points
   would pass within `R` of a zone centre (sparse sampling), and at gaps (> 1000 m, or
   > 300 s with > 100 m movement). After down-sampling and rounding, the output geometry is
   re-verified and split again (down-sampling can create chords across a zone).
   Output: ≤ 16 segments, ≤ 512 points, ≥ 2 points/segment (zome limits); slivers < 50 m and
   surplus segments (keeping the longest) are dropped.
4. **Precision:** 5 decimal places (≈ 1.1 m). GPS accuracy is 3–5 m, so nothing real is lost;
   4 dp (≈ 11 m) visibly distorts routes. Rounding is not a privacy mechanism.
5. **Elevation profile:** derived only from retained (unmasked) raw points, ≤ 128 samples,
   integer metres. Without the raw track, an existing profile is kept only if current zones
   remove nothing from the existing route; otherwise it is omitted (its samples cannot be
   attributed to positions).
6. **Re-masking:** `buildPublicationPayload` re-applies the zones passed on every call (raw
   track preferred, else the entry's existing public segments), so a zone added later also
   masks routes on any later update/republication. While the vault is locked zones are
   unreadable and the repository refuses to send a route (`VAULT_LOCKED`, fail closed).
7. `hideMap` removes route and elevation profile; `hideBiometrics` removes HR/power/cadence
   aggregates (removed, not hidden from view; the zome also rejects inconsistent flags,
   `activity.rs:341-351, 400-408`).
   **`hideBiometrics` is on by default for public activities:** averages are published only when
   the athlete ticks "Share average heart rate, power and cadence" in the publish step
   (`shareBodyStats`, `src/privacy/bodyStats.ts`). Activities that were already public keep
   their setting; copies peers already hold cannot be recalled. The same applies to copies shared
   with followers, and choosing it for followers does not carry over to publishing.
8. The same sanitiser is used for private summaries, so limits and masking also apply to
   content stored privately (defence in depth if a record later becomes public).

### First-time setup guide (Network Mode)
`src/components/SetupGuide.tsx` explains what is public, offers privacy zones and states that
publishing cannot be undone. It covers the UI until each identity finishes it on this device
(`src/domain/setupGuide.ts`, `localStorage`), so the profile, activities, comments, kudos, follows
and clubs cannot be shared through the UI before it has been seen. Adding a zone is optional; skipping
it shows a warning. This is guidance, not access control: a modified client can bypass it.
In Network Mode a zone cannot be saved on the form's built-in example location.

### Residual risks (not mitigated in v1)
- **Already-published routes** stay on peers; adding a zone does not recall them (§11).
- **Gap geometry:** the visible gap is a circle of radius `R` around the masked centre; the
  true point lies within `0.55·r` of that centre. Many activities from one home with the same
  zone reveal the gap circle precisely, hence a disk of radius `0.55·r` (≤ 1.1 km) containing
  home — never the point itself. Re-randomising the centre between activities would let an
  observer intersect circles: **do not re-randomise after publishing**; the UI offers it, and
  users should be warned (request to Agent 5 / UI copy).
- **Totals vs. visible route:** `distance_metres`/times cover the full track. The hidden length
  (total − visible) constrains home to roads at that network distance from the visible ends.
  Same trade-off as mainstream services; documented, not mitigated.
- **Road-network inference:** where only one road enters the zone, the entry point and
  direction narrow the location; larger radii help.
- `started_at` and action timestamps reveal routine (§4).
- Zones protect only routes that pass through them; a route starting just outside a zone is
  fully published.

## 7. Cryptography and key management

| Item | Parameters |
|---|---|
| Agent identity / action signatures | Ed25519 via Lair keystore (conductor). TrailMesh code never handles agent private keys. |
| Zome-call signing (UI session) | Ed25519 key pair from `@holochain/client` `generateSigningKeyPair()`, memory only, one per session. |
| Vault KDF | PBKDF2-HMAC-SHA256, 128-bit random salt per vault, **600 000** iterations for new configs (OWASP 2023). Stored iteration count honoured; accepted range 100 000 – 10 000 000 (tampered configs → `VaultIntegrityError`). Local Demo configs created with 210 000 still unlock. |
| Vault cipher | AES-GCM-256, fresh random 96-bit IV per encryption (no reuse; far below the 2^32-per-key bound). Network-Mode payloads bind AAD `trailmesh.net-vault.v1|<scope digest>|telemetry` or `…|zone|<id>` so ciphertexts cannot be moved between vaults or record kinds undetected. Telemetry AAD is deliberately not hash-bound so `moveTelemetry` works while locked (swap between two of the user's own records by a disk attacker is accepted). |
| Verifier | AES-GCM encryption of a constant; wrong key fails the GCM tag → `InvalidVaultPassphraseError`. It offers no oracle beyond what any ciphertext already gives an offline attacker; cost per guess = PBKDF2 cost. |
| Passphrase | ≥ 8 characters (Network vault), NFC-normalised; never stored; no recovery (no server). Offline guessing of weak passphrases by a disk attacker is the main residual risk. |
| Keys at rest | Non-extractable `CryptoKey` in memory; `lock()`, `close()` and page reload drop it. No auto-lock timer in v1 (request). |

## 8. Personal Data Vault (Network Mode) — `src/privacy/NetworkVault.ts`

- One IndexedDB database per **(DNA hash, agent key)**:
  `trailmesh_net_vault_v1::<first 32 hex of SHA-256("trailmesh.net-vault.v1|dna|agent")>`;
  the full digest is stored and checked on open. Never shares a database with Local Demo
  Mode (`trailmesh_local_v1`). Identity isolation is not access control against same-origin
  script.
- Stores: `meta` (scope digest, encryption config: salt/verifier/iterations — no secrets),
  `telemetry` and `bodyStats` (keyed by original action hash), `zones`, `redirects` (identity changes).
- When encryption is enabled, telemetry, body stats, privacy zones, training settings **and planned workouts** are encrypted. While locked:
  `getTelemetry`/`getBodyStats` → `{ locked: true }`; `putTelemetry`, `putBodyStats`, `listPrivacyZones`, `savePrivacyZone`
  → `VaultLockedError` (zone listing throws even if there are no zones, so callers can never
  mistake "locked" for "no zones" and publish unmasked).
- Plaintext metadata kept for the summary while locked: action hashes, `privacyZoneApplied`,
  `maskedPointCount`, stored-at time, zone ids and enabled flags (reveals the *number* of
  active zones, not their location).
- `enableEncryption` re-encrypts existing rows (also changes the passphrase when unlocked);
  crypto runs outside the IDB transaction, then one transaction commits; a sweep encrypts any
  plaintext row another tab wrote meanwhile. Single-tab use is assumed.
- `exportBundle` (schema `trailmesh.network-export.v1`) is user-authorised; includes
  summaries, optionally telemetry with training settings, planned workouts and (by default with telemetry) zones **in plaintext**
  with a warning, plus the user's own profile and muted/blocked athletes; never vault keys, passphrases, salts, verifiers or ciphertext; lists items it
  could not decrypt in `lockedItems`.
- **Restore** (`backup.ts` reader, `restore.ts` engine): the file is untrusted input. Only known,
  range-checked fields are copied; a damaged zone list rejects the whole file. Zones are saved
  before activities. Every restored activity is a **private** record with `confirm_public: false`,
  whatever it was before. Its route is the backup's already masked one, re-masked with current
  zones, never one newly derived from the raw track (the zones that protected it may be missing).
  Refused while the vault is locked, and stopped if the agent or DNA changes part-way.
- **Backup password** (optional, `backupFile.ts`): the backup is gzipped and encrypted with
  AES-GCM-256 under a PBKDF2-SHA256 key (600 000 iterations, fresh salt and IV per file). The
  plaintext header (format, iterations, salt, IV) is authenticated. At least 8 characters, never
  stored, separate from the vault passphrase, no recovery. The file still shows that it is a
  TrailMesh backup and roughly how large. A weak password can be guessed offline.
- Restore also puts back averages hidden from a public activity (`bodyStats`) and, if none are set
  here, training settings. Planned workouts are matched by id; ones already here are kept as they are.
- Restore adds only what is missing. Activities are matched by action hash, else by start time,
  elapsed time and distance, so it can be repeated after an interruption. The public profile is
  restored only if the user ticks it. Local Demo and Network backups are not interchangeable.

## 8a. Muted and blocked athletes — `src/privacy/hiddenAthletes.ts`

- One IndexedDB database per identity, `trailmesh_hidden_athletes_v1::<digest of dna|agent>`
  (Local Demo Mode has its own). Rows: agent key, `muted`/`blocked`, name when hidden, time.
- Device-local: no zome call is made and the list is never published. It is **not encrypted**,
  even when vault encryption is on, so that hiding keeps working while the vault is locked.
- Muted: activities are left out of the feeds and Explore. Blocked: comments, kudos, profile and
  clubs the user has not joined are left out too. Both repositories filter before the UI.
- If the list cannot be read, feeds report an error rather than show hidden athletes.
- Blocking also unfollows. That deletes a follow link, which **is** visible on the network.
- Blocking also removes them from the approved followers (§9), so what is shared with followers
  afterwards is closed to them. The key change is visible on the network, but not whom it is about.
  Their new follow requests are hidden. If the removal fails, the user is told how to retry.
- This is **not access control**. A blocked peer can still read public activities and comment on
  them, and everyone else still sees those comments. A new agent key is a new athlete.
- `get_social_summaries` returns only a comment total, so a feed card in Network Mode can count
  blocked comments until its comments are opened.
- Included in backups (`hiddenAthletes`: agent key, level, name), so an unprotected backup file
  reveals it. Restore adds missing athletes only; a level already set here is kept.

## 9. Restricted sharing (followers / club)

`followers` and `club` are stored as `PrivateActivity` with the requested visibility and are
**never** published or downgraded to public.

- **Followers:** once the athlete turns sharing on and confirms, the `sharing` network also carries
  an encrypted copy of the sanitised summary for approved followers (a group key per audience, sealed
  to each follower, replaced when one is removed). Design, public metadata and limits:
  `docs/PRIVATE_SHARING.md`. **It has not had an outside security review.** With sharing off, or if
  sealing fails, the activity stays private and is reported as `restricted_unavailable`.
- **Club:** fails closed (`restricted_unavailable`). A cloned club DNA with membrane proofs would
  need an issuer and revocation, and members would still copy data.

Anyone who could open a record may keep it forever, including followers removed later.

## 10. Malicious peers: what validation enforces

Enforced (all peers, deterministic): field ranges, string byte limits, route/elevation
limits and `hide_map`/`hide_biometrics` consistency for public activities
(`activity.rs:274-410`); entry size cap; updates only by the original author, only on the
original Create, same entry type; deletes only by the author of a Create; index links based
on the author and targeting the author's own PublicActivity Create; day-bucket base matches
the tag day; follows/kudos/membership links are self-only; comments/kudos only on a
PublicActivity Create; comment index link must match the comment's `activity_hash`; profile
and directory links self-only; profiles undeletable; comments immutable; CapGrant self-delete
only (ADR 0004).

Not enforced / not enforceable:
- **Private entry content** is never seen by other validators (`lib.rs:262`): a modified
  client can store anything in its own private entries (affects only itself).
- Truthfulness of summaries (distance, times, route) — anyone can publish fake activities.
- Spam/flooding: open membrane, unlimited activities, comments, kudos, follows, clubs and
  index links per author (bounded readers: day buckets, attempt budgets, dedupe).
- Whether a kudos/comment target was deleted (not deterministic).
- Day-bucket tags are not compared with entry content (`activity.rs:146-151`); readers check
  the bucket day and dedupe.
- A peer can withhold data or serve stale results; it cannot forge another agent's actions.

## 11. Deletion and portability

- Deleting an activity withdraws its index links and marks the record deleted; peers that
  already hold the public entry keep it. There is **no global erasure**; visibility changes
  from public to private create a new record but cannot recall the old one.
- Deleting raw telemetry removes it from this device's vault (IndexedDB deletion is not
  secure erasure of the underlying disk).
- Profiles cannot be deleted (only updated); comments only by their author.
- Export: Network Mode `exportBundle` (§8); summaries come from the user's own chain.
- Restore (§8) does not recover an identity. On a new agent key, activities become new private
  records; kudos, comments, follows and clubs stay with the old key, and records it published
  stay public and cannot be withdrawn by the new one. Each restored activity adds one action whose
  metadata is public (§4), so peers can see how many records were added and when.

## 12. Security review findings (2026-12-11, read-only review of other agents' work)

Severity: High = privacy rule violated in a normal flow; Medium = realistic leak or missing
control; Low = hardening; Info = documented trade-off. No High findings.

| ID | Sev | Location | Finding | Recommendation (owner) |
|---|---|---|---|---|
| M1 | Medium | `src/components/ActivityRouteMap.tsx:6-7`, `src/components/PrivacyZonesManager.tsx:14-15` | Map tiles load from `tiles.openfreemap.org`: viewing your own raw track, or picking a zone centre, sends high-zoom tile requests around your home with your IP. | Offline/neutral basemap by default, explicit opt-in for remote tiles, or self-hosted tiles (Agent 5; Agent 4 added a notice in the zone picker). |
| M2 | Medium | `index.html:20-23` | Google Fonts are fetched on every app load (IP + timing to Google). | Self-host fonts (Agent 5 / lead). |
| M3 | Medium | `index.html` (no CSP) | No Content-Security-Policy. Any script running in the UI origin can read the in-memory cap secret/signing key, unlocked vault data and IndexedDB. | Strict CSP: `script-src 'self'`, `connect-src 'self' ws://127.0.0.1:*`, `img-src 'self' data: https:` (or tighter), `object-src 'none'`, `base-uri 'none'` (lead / Agent 5). |
| M4 | Medium | `profile.rs:71-77` + `src/components/AthleteAvatar.tsx:47-51` | Any `https://` avatar URL is auto-loaded: a profile author can use it as a tracking pixel (learns viewers' IP and when they view feeds). `referrerPolicy="no-referrer"` helps but does not hide the IP. | Click-to-load remote avatars or only render avatars of followed agents; long-term: content-addressed images on the DHT (Agent 5; validation change would alter the DNA hash). |
| L1 | Low | `src/pages/ActivityDetailPage.tsx:192-216`, `src/holochain/mappers.ts:174` | Detail map draws the flattened `publicRoutePoints`, i.e. straight lines across masked gaps. No new data leaks (end points are already public) but it contradicts the split guarantee and misleads users. Local Demo creators (`ImportActivityModal`, `ActivityFormModal`, `seed.ts`) still store only `publicRoutePoints`. | Render `publicRouteSegments` as separate lines everywhere; store `publicRouteSegments` from `applyPrivacyZones().publicRouteSegments` (Agent 5). |
| L2 | Low | `src/components/ImportActivityModal.tsx:307` | Local Demo elevation sparkline is computed from the full raw track, including masked sections. Network Mode is safe (`buildPublicationPayload` re-derives it from retained points when the raw track is passed). | Use `maskRouteToSegments(...).retainedPoints` or `buildPublicationPayload` (Agent 5). |
| L3 | Low | `scripts/lib/session.ts:67-86`, `scripts/vite-plugin-trailmesh-session.ts:237` | Each session adds a new assigned cap grant that is never revoked; grants accumulate on the chain and stay valid for their (ephemeral) signing keys. | Revoke the previous grant for the same agent/origin (`deleteCapGrant`; allowed by ADR 0004) (Agent 1). |
| L4 | Low | `src/holochain/errors.ts:145-151` | `userSafeMessage` shows any non-`HolochainError` `Error.message` unless it matches a denylist. Fragile if a dependency wraps conductor text in another error class. | Allowlist known local error classes (`TrailMeshNetworkError`, `VaultLockedError`, `InvalidVaultPassphraseError`, `PublicationSanitiserError`) (Agent 5). |
| L5 | Low | `src/holochain/connection.ts:256` | Health-check `callZome` bypasses the single guarded call path (payload `null`, harmless today). | Route through the guarded wrapper (Agent 5). |
| L6 | Low | `src/repositories/HolochainFitnessRepository.ts:339-366` | Record is committed before telemetry is stored; if the vault write fails the raw track is lost (availability, not a leak). | Write telemetry under a pending key first, then move (Agent 5). |
| L7 | Low | `activity.rs:146-169`, `lib.rs:77-82` | Open membrane + unbounded index links: an author can index an activity into many day buckets or flood comments/kudos. Readers dedupe and cap attempts (`coordinator/activities/src/lib.rs:337-370`). | Accept for v1; consider per-author rate limits in coordinators and membrane proofs later (Agents 2/3, lead). |
| I1 | Info | `src/repositories/HolochainFitnessRepository.ts:486` | `updateActivity` re-masks the existing public route (not the raw track) with current zones; elevation profile is dropped when a zone intersects. Safe; slightly lossy. | Optionally pass vault telemetry as `rawTrack` when unlocked (Agent 5). |
| I2 | Info | `package.json:7` | `npm run dev` binds Vite to `0.0.0.0`; the session broker still refuses non-loopback peers (`vite-plugin-trailmesh-session.ts:123-138`), but the UI is LAN-reachable. `holochain:dev` binds loopback (`scripts/dev.ts:123`). | Bind `dev` to 127.0.0.1 (lead). |
| I3 | Info | `scripts/dev.ts:91` | `.dev/runtime.json` (0600) contains the network seed; bootstrap/relay are loopback-only, so low value. | Accept (dev only). |
| I4 | Info | `package.json:21,26` | `@google/genai` and `express` are unused by `src/`/`scripts/`; they enlarge the supply-chain surface. | Remove (lead). |
| I5 | Info | `PrivacyZonesManager.tsx` "Re-randomise" | Re-randomising a zone centre after routes were published lets observers intersect gap circles (§6). | Warn in UI copy before re-randomising (Agent 5/4 follow-up). |

Positive observations: ownership is derived from action authors throughout; CapGrant
self-delete preserved (`lib.rs:157-165`); validation/coordinator errors carry no values;
`hide_map`/`hide_biometrics` enforced in validation; broker never forwards conductor text
and never logs secrets; keystore passphrase stdin-only; bootstrap/relay loopback-only with
explicit relay URL; Network repository runs `buildPublicationPayload` and
`assertSafeOutgoingPayload` on every create/update and fails closed when zones are locked;
`followers`/`club` stored privately.

Incomplete at review time: Agent 1 and Agent 5 were still working; findings above reflect
files as they existed on 2026-12-11 and should be re-checked after their final commits.

### Resolution status (lead, after integration and QA)
| ID | Status | Evidence |
|---|---|---|
| M1 | **Fixed (opt-in)** | Online maps are off by default (`src/components/basemap.ts`, the only module that names the tile server). Routes and the zone picker use a built-in background with no URLs until the user confirms a notice naming OpenFreeMap, their IP address and viewed areas; Settings turns it off again. Browser e2e: 0 tile requests before opt-in and after opt-out. Residual: users who opt in still reveal viewed areas, and the CSP must keep allowing the tile origin. Roadmap: downloadable regional maps. |
| M2 | **Fixed** | Inter and JetBrains Mono are bundled from `@fontsource-variable/*`; the Google Fonts links are gone and the CSP allows fonts and stylesheets only from the app itself. |
| M3 | **Fixed for production builds** | `vite.config.ts` `productionCsp()` injects a CSP meta at build time: `script-src 'self' 'wasm-unsafe-eval'` (WASM only, for libsodium in `@holochain/client`; no JS eval), `connect-src 'self' ws://127.0.0.1:* ws://localhost:* https://tiles.openfreemap.org`, `object-src 'none'`, `base-uri 'none'`. Verified: production build served by `vite preview`, headless Chromium visited Home, Activities, Explore, Clubs, Training, Data Vault and an activity detail map: 0 CSP violations, 0 page errors. Not applied to the Vite dev server (inline HMR scripts). |
| M4 | Fixed by Agent 5 | `AthleteAvatar.tsx`: in Network Mode (or outside the provider) remote avatar URLs are never loaded; initials are shown. Local Demo loads only `https:` URLs. |
| L1, L2, L4, L5, L6 | Fixed by Agent 5 | Frontend integration commit. |
| L3 | Fixed by Agent 1 | One live grant per agent; superseded grants deleted (verified in broker e2e). |
| L7 | Accepted for v1 | Documented. |
| I2 | Fixed | `npm run dev` binds 127.0.0.1. |
| I4 | Fixed | `@google/genai`, `express`, `@types/express` removed. |

