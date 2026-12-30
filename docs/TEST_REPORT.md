# TrailMesh — Test Report (QA, Agent 6)

Date: 2026-12-11. Host: 4 CPU, 15 GB RAM, Linux 6.18 **without IPv6**. Toolchain: Rust 1.97.0,
holochain/hc 0.7.2 + kitsune2-bootstrap-srv 0.5.4 from `HOLOCHAIN_BIN_DIR=/home/user/.hc-tools/bin`,
Node 22, vitest 3.2.7. Bundle DNA hash (no network seed): `uhC0kdQOWS-tE2XlDF4u7qnOhVezxFkEhi3lYuDCNlcCpLmtYKcCW`.

**Rule applied throughout: a test is reported PASS only if it was executed here and the output was
observed.** Categories: *unit* (pure TS / mocks), *real-conductor* (in-process Sweettest
conductors), *genuine cross-peer network* (separate `holochain` OS processes over a project-owned
loopback bootstrap/relay), *browser* (headless Chrome driving the real UI), *not executed*.

## 1. Summary

| Suite | Category | Command (repository root) | Result |
|---|---|---|---|
| Unit / contract / privacy (10 files) | unit | `npx vitest run` | **110/110 PASS** (incl. B1 regression test added by lead) |
| Sweettest `validation` (58 scenarios) | real-conductor (1 conductor + probe) | see §3 | **58/58 PASS** |
| Sweettest `multi_agent` (13 scenarios, 3 conductors) | real-conductor, in-process network | see §3 | **13/13 PASS** (iroh pin now committed; failed before the pin, §3.2) |
| Sweettest `authorship` S4 (14 scenarios) | real-conductor, in-process network | see §3 | **14/14 PASS** |
| Sweettest `transport_smoke` | real-conductor, in-process network | see §3 | **3/3 PASS** |
| Real-process multi-agent (8 tests) | **genuine cross-peer network** | `HOLOCHAIN_BIN_DIR=… npx vitest run --config tests/multi-agent/vitest.config.ts` | **8/8 PASS** (61 s) |
| Browser e2e, Network Mode (10 steps) | browser + genuine network (2 conductors) | `HOLOCHAIN_BIN_DIR=… npx tsx tests/e2e/network-ui.e2e.ts` | **10/10 PASS** (re-run by lead after fixes) |
| Browser e2e, Local Demo Mode S14/S15 + mobile (6 steps) | browser | same | **6/6 PASS after B1 fix** (failed 6/6 before; §5) |
| `npm run holochain:test` (full pipeline) | all of the above except e2e | `npm run holochain:test` | **exit 0, all 5 stages PASS** (§6) |
| CI workflow `.github/workflows/trailmesh.yml` | — | — | PASS on GitHub ([run](https://github.com/ConorTttttt/Holorun/actions/runs/52644736894), 2026-12-30): both jobs green, DNA hash identical to local builds |

## 2. Unit tests (vitest, `vitest.config.ts`)

`npx vitest run` → `Test Files 9 passed (9)`, `Tests 107 passed (107)`.

| File | Tests | Covers |
|---|---|---|
| `tests/unit/holochain/mappers.test.ts` | 14 | wire ↔ domain mapping (snake_case, µs timestamps, visibility/sharing status) |
| `tests/unit/holochain/errors.test.ts` | 6 | `TM_ERR:`/`TM_INVALID:` → typed codes; raw conductor text never surfaced |
| `tests/unit/holochain/contract.test.ts` | 5 | TS `UI_CALLABLE_FUNCTIONS` == Rust `trailmesh_api::UI_CALLABLE_FUNCTIONS`; struct fields; LIMITS constants |
| `tests/unit/repositories/localRepository.test.ts` | 11 | LocalFitnessRepository (fake-indexeddb): seed, CRUD, non-author refusal, kudos dedupe, comments, follow, private-feed exclusion, zones, vault encrypt/lock/wrong passphrase/unlock (raw IDB checked), export, reset |
| `tests/unit/repositories/holochainRepositoryPayloads.test.ts` | 6 | **S11/S10 (mock transport)**: every zome payload passes `assertSafeOutgoingPayload`; no file name, passphrase, salt, ciphertext, IV, zone label/coords, HR/power/cadence samples or raw track; public route keeps > radius from TRUE location; CONFIRMATION_REQUIRED; followers → `confirm_public=false`; locked vault → VAULT_LOCKED with no call |
| `tests/unit/privacy/*` (Agent 4, included unchanged) | 65 | publication 11, outgoingGuard 33, privacyZones 13, networkVault 8 |

## 3. Sweettest (`tests/sweettest`, crate `trailmesh_sweettest`)

Common env: `CARGO_TARGET_DIR=$PWD/target/sweettest CARGO_PROFILE_DEV_OPT_LEVEL=1 CARGO_PROFILE_DEV_DEBUG=0 CARGO_BUILD_JOBS=3`,
`cargo test -p trailmesh_sweettest --test <name> -- --test-threads=1 --nocapture`.
Setup: `SweetConductorBatch::from_config_rendezvous` (in-process `kitsune2_bootstrap_srv` on 127.0.0.1 as
bootstrap **and** relay), each agent on its own `SweetConductor`, bounded polling (`eventually!`, 500 ms, 90 s)
plus `await_consistency`. Raw-write negatives use a **test-only coordinator `tm_qa_probe`**
(`tests/sweettest/probe_zome`) added in memory via `DnaFile::update_coordinators`; the harness asserts the
DNA hash is unchanged (coordinators are not part of the hash), so integrity validation alone is exercised.

Environment workaround (documented, not a product change): holochain 0.7.2 `WebsocketListener::dual_bind`
binds `::1` too and only falls back on `AddrNotAvailable`; this kernel returns EAFNOSUPPORT → the harness
removes the admin websocket from `SweetConductorConfig` (`sweet_config()`), which Sweettest does not need.

### 3.1 `validation` — 58/58 PASS (15.9 s)
16 malformed summaries × {coordinator public, coordinator private, raw integrity write}: oversized
title/description/source device; NaN / negative / ∞ distance; HR out of range; lng/lat out of range;
> 16 segments; > 512 points; 1-point segment; `hide_map` + route; `hide_map` + elevation;
`hide_biometrics` + HR; > 128 elevation samples. Profile: oversized display name, `javascript:` avatar,
NaN goal. Social: raw + coordinator self-follow; raw comment on missing activity (rejected,
`DepMissingFromDht` accepted); raw comment on private activity; raw kudos on private activity.
Output: `TM_SCENARIO SUMMARY passed=58 failed=0`, `test result: ok`.

### 3.2 Networked Sweettest and the iroh lockfile mismatch (B2 — fixed by lead: pin committed)
On the committed `Cargo.lock` the in-process network never delivers data:
`transport_smoke` → `peers visible` PASS, `await_consistency (60s)` FAIL, `peer 1 reads record` FAIL;
`multi_agent` → `passed=1 failed=2` (S1 profile never visible to Bob in 90 s; S2 `get_activity` timeout).
`RUST_LOG` trace root cause (kitsune2_bootstrap_srv::iroh_relay_axum): **"Relay WebSocket ended: the relay
denied our authentication (signature invalid)"** → "relay known down". The workspace lock resolves
`iroh`/`iroh-relay`/`iroh-base` **1.7.0**, while holochain-0.7.2's own lock (the published binaries) uses
iroh **1.5.0** and kitsune2_bootstrap_srv uses 1.4.1. Running the LD_PRELOAD IPv6 shim instead of the
admin-WS workaround made no difference (same failure).

**Verification of the fix** (scratch copy of `trailmesh/`, nothing in the repo changed):
`cargo update --offline -p iroh --precise 1.5.0` (+ `iroh-relay`, `iroh-dns` 1.5.0; `iroh-base` stayed 1.7.0), then
`TM_DNA_PATH=<repo>/workdir/trailmesh.dna TM_QA_PROBE_WASM=<repo>/target/qa-probe/…/tm_qa_probe.wasm cargo test --offline -p trailmesh_sweettest --test …`:

| Test | Result with iroh 1.5.0 pin |
|---|---|
| `transport_smoke` | PASS (26.5 s): peers visible, await_consistency, peer 1 reads record |
| `multi_agent` | **13/13 PASS (64.8 s)** — see matrix §7 |
| `authorship` (S4) | **14/14 PASS (40.6 s)** |

Recommendation (lead owns `Cargo.lock`): pin `iroh`, `iroh-relay`, `iroh-dns` to `=1.5.0` in the workspace
lock (`cargo update -p iroh --precise 1.5.0` etc.). Only the native test/conductor build is affected; zome
WASM and the DNA hash are not (no iroh in the zomes).

### 3.3 S4 authorship evidence (iroh pin run; observed error codes)
S4a coordinator update by Bob → `TM_ERR:NOT_AUTHOR`; S4b coordinator delete → `TM_ERR:NOT_AUTHOR`;
S4c raw `update_entry` → `TM_INVALID:NOT_AUTHOR`; S4d raw `delete_entry` → `TM_INVALID:NOT_AUTHOR`;
S4e raw delete of Alice's PRIVATE activity → `TM_INVALID:NOT_AUTHOR`; S4f forged AgentToPublicActivities
link on Alice's base → `TM_INVALID:LINK_BASE_NOT_AUTHOR`; S4g forged follow with base=Alice →
`TM_INVALID:BAD_LINK_BASE`; S4h kudos with giver=Charlie → `TM_INVALID:BAD_LINK_TARGET`; S4i delete of
Alice's follow link → `TM_INVALID:NOT_LINK_AUTHOR`; S4z Alice's record byte-identical on all 3 conductors.

## 4. Real-process multi-agent (`tests/multi-agent`) — genuine cross-peer network

`HOLOCHAIN_BIN_DIR=/home/user/.hc-tools/bin npx vitest run --config tests/multi-agent/vitest.config.ts`
→ `Tests 8 passed (8)`, 59.4 s. Harness: Agent 1's `startDevNetwork({agents:['alice','bob','charlie']})`,
`openAppSession` (origin `trailmesh-qa`, `UI_CALLABLE_FUNCTIONS` only), `@holochain/client` 0.21.2
`AppWebsocket` signed zome calls. Evidence from the run:
```
run 2dc0ee50: bootstrap http://127.0.0.1:36335, ipv6Shim=true, dna uhC0kcScvKdl…(random network seed)
alice: pid 15121 agent uhCAkxConBA-…   bob: pid 15122 agent uhCAk5tPLLz-…   charlie: pid 15127 agent uhCAkgF5RvqX…
S10 publication report: masked=182 segmentsRemoved=0 applied=true
S10 bob: 2 segments, closest approach to true location 405 m (zone radius 300 m)
S12 bob pid 15122 -> 15293
```
S1 3.3 s, S2 1.2 s, S3 1.2 s, S5 2.2 s, S6 1.1 s, S7 1.3 s, S8+S10 18.7 s, S12 7.7 s — all PASS.
Three separate `holochain` processes with distinct agent keys and one DNA hash exchanged data only via
the loopback bootstrap/relay → **genuine P2P between separate conductor processes is demonstrated**.

- **S8/S10 disk scan:** needles = private marker + true-location coordinate strings (6-dp coordinates,
  lng,lat pairs at 5 and 4 dp) over every file in each conductor data dir: no hits for Bob/Charlie
  (or anyone). **Verdict INCONCLUSIVE for database files**: the positive control (marker in Alice's own
  DB) is negative because conductor databases are SQLCipher-encrypted. Plaintext conductor logs were
  scanned meaningfully (no hits). API-level S8 checks (get/feeds/lists exclude the private record) are
  conclusive and PASS.
- **S12:** Bob's websocket is dropped first, conductor stopped, Alice publishes, Charlie sees it, Bob
  restarts (new pid, new app port → fresh session) and sees it exactly once; Bob's follow persists.
  (An earlier run hung 600 s awaiting `WsClient.close()` on the dead socket; fixed in the harness with a
  bounded close.)
- iroh UDP binds 0.0.0.0 (known kitsune2 limitation); no test assumes loopback-only UDP.
- After each run: no `holochain`, `kitsune2-bootstrap-srv`, `lair` or vitest process left (checked with `ps`).

## 5. Browser e2e (`tests/e2e/network-ui.e2e.ts`)

`HOLOCHAIN_BIN_DIR=/home/user/.hc-tools/bin TM_E2E_OUT=<dir> npx tsx tests/e2e/network-ui.e2e.ts`
Starts `scripts/dev.ts --agents alice,bob --port <free>` (own process group, stopped with SIGINT→SIGTERM),
Playwright **library** loaded from the global install `/opt/node-tools/node_modules/playwright` 1.63
(`TM_PLAYWRIGHT_MODULE`), browser `/usr/bin/google-chrome` (`TM_CHROME`); no `playwright install`, no new
project dependency (minimal local types in `tests/e2e/pw-types.ts` keep `npm run lint` clean).
`TM_E2E_UI_URL=<url>` runs only the Local Demo part against an already served UI.

Since 2026-12-30 CI runs this script on every pull request (step "browser tests against real conductors"
in `.github/workflows/trailmesh.yml`), with the runner's Chrome and Playwright installed outside the
project. When a step fails, the screenshots and dev log are attached to the run for 7 days.
The table below is the first recorded run; the script has gained steps since.

QA run before the B1 fix (`TM_E2E SUMMARY 10 passed, 6 failed`, 218 s). After the fix the lead re-ran it: **16 passed, 0 failed** (§6).

| Step | Result |
|---|---|
| alice connects in Network Mode; status panel shows real AgentPubKey (`uhCAk…`) + DnaHash (`uhC0k…`) | PASS |
| alice creates profile | PASS |
| alice creates PUBLIC activity through the publish-confirmation dialog | PASS |
| alice sees it in "My Activities" | PASS |
| bob (2nd browser context) connects: different agent key, same DNA | PASS |
| bob creates profile | PASS |
| bob sees alice's activity in the Community feed (served by bob's conductor) | PASS |
| bob gives kudos | PASS |
| bob comments | PASS |
| alice eventually sees kudos (1) and bob's comment | PASS |
| S14 Local Demo feed renders | FAIL before fix (B1) → **PASS after fix** |
| S14 no network status panel in Local Demo | FAIL before fix (B1) → **PASS after fix** |
| S15 Training page | FAIL before fix (B1) → **PASS after fix** |
| S15 Data Vault page | FAIL before fix (B1) → **PASS after fix** |
| S15 Import modal | FAIL before fix (B1) → **PASS after fix** |
| Mobile viewport (390×844) screenshot, no horizontal overflow | FAIL before fix (B1) → **PASS after fix** |

**B1 (Agent 5, `src/components/syncStatus.ts`) — Local Demo Mode was unusable. FIXED by lead** with the suggested line; regression test `tests/unit/components/syncStatus.test.ts`. The sidebar "Conductor Offline" label is also fixed.
`getEntrySyncStatus` calls itself when `backendMode !== 'holochain_network'`:
```ts
if (backendMode !== 'holochain_network') {
  return getEntrySyncStatus(entry, backendMode);   // infinite recursion
}
```
→ `RangeError: Maximum call stack size exceeded` in `<ActivityFeedCard>`; with no error boundary the
whole React tree unmounts (blank page). Also used by ActivitiesPage, ActivityDetailPage, DataVaultPage,
ActivityFormModal. Suggested fix: `return getHonestSyncStatus(entry.visibility, backendMode);`.
Diagnostic only (not counted as pass): with exactly that line changed in a scratch copy served by Vite,
all 6 Local Demo steps passed (17 demo cards, Training, "8 total local activities", import modal, mobile
screenshot without overflow).

Minor UI findings (Agent 5): the sidebar profile button always shows "Conductor Offline" in Network Mode,
even while connected (`AppShell.tsx` line ~154 keys only on `backendMode`). Feed cards remount after
kudos/scope changes, collapsing an open comment panel. Feed-card comments have no `comment-item` testid
(only the detail page has it). One 404 resource request on page load (not investigated).

## 6. `scripts/test-holochain.sh` (`npm run holochain:test`)

Stages: build zomes → pack → build QA probe → Sweettest (all test binaries) → real-process multi-agent
(→ optional e2e with `TM_TEST_E2E=1`). All stages run; exit 1 if any failed (`TM_TEST_FAIL_FAST=1` stops early).

Final run by the lead after committing the iroh pin (2026-12-11 12:37–12:45 UTC,
`npm run holochain:test`, `HOLOCHAIN_BIN_DIR` defaulting to `~/.hc-tools/bin`), **exit 0**:
```
PASS  build zomes (13 s)
PASS  pack DNA + hApp (1 s)
PASS  build QA probe coordinator (41 s)
PASS  Sweettest (in-process conductors) (306 s)   authorship 14/14, multi_agent 13/13,
                                                  transport_smoke 3/3, validation 58/58
PASS  real-process multi-agent (3 holochain processes) (65 s)   8/8
```
S10 in this run: closest approach of Bob's copy of the public route to the true location 395 m
(zone radius 300 m). No `holochain`, `kitsune2-bootstrap-srv` or `lair` process remained afterwards.

An earlier run (QA, before the pin) failed the Sweettest stage: authorship 7/14 (Bob never
received Alice's data, so raw-write negatives hit "mandatory record is missing" instead of
validation). This is B2, and the pin fixes it.

Browser e2e (lead, after the B1 fix): `TM_E2E SUMMARY 16 passed, 0 failed`. One console error:
a 404 for a static resource (most likely `/favicon.ico`; the app ships none). Not a
functional failure. The Data Vault step asserts only that the page renders (its counter
still read "Loading..." when checked); this is a weak assertion.

## 7. Scenario matrix S1–S15

| # | Scenario | Sweettest (in-process) | Real processes | Browser | Status |
|---|---|---|---|---|---|
| S1 | identity: 3 keys, 1 DNA | PASS | PASS | PASS (2 agents) | PASS on real network |
| S2 | public activity visible to Bob+Charlie | PASS | PASS | PASS | PASS |
| S3 | update: same original hash, history; stale update; class change | PASS | PASS | — | PASS |
| S4 | non-author update/delete — coordinator + raw writes | PASS 14/14  | partial (Bob update refused, in S3) | — | PASS |
| S5 | kudos add/remove/dedupe (+ forged dup link) | PASS | PASS | kudos PASS | PASS |
| S6 | comment visible to others | PASS | PASS | PASS | PASS |
| S7 | follow/unfollow feed | PASS | PASS | — | PASS |
| S8 | private activity invisible (API, raw get) | PASS | PASS (API); disk scan inconclusive | — | PASS (API) |
| S9 | followers/club fail closed (`restricted_unavailable`) | PASS | — | — | PASS |
| S10 | privacy-zone masking of public route | unit PASS | PASS (395–410 m > 300 m across runs) | — | PASS |
| S11 | vault data never in payloads | unit PASS (mock transport) | — | — | PASS (unit only) |
| S12 | network interruption / reconnect, no duplicates | — | PASS | — | PASS |
| S13 | delete withdraws links on all peers | PASS | — | — | PASS |
| S14 | Local Demo Mode isolated + renders | unit (LocalFitnessRepository) PASS | — | PASS (after B1 fix) | PASS |
| S15 | Local Demo training/vault/import pages | — | — | PASS (after B1 fix) | PASS |
| — | clubs: create, join, member list, feed, refused edit | PASS | join PASS | — | PASS |
| — | clubs: leave and rejoin seen by the other agents | PASS | leave PASS | — | PASS |
| — | mute and block: hidden for one person only, survive a reload, can be undone; a block ends the follow | unit PASS | — | PASS (2 agents) | PASS |
| — | training page from an imported run: calendar, load, heart-rate zones after a reload; never shown to a peer | unit PASS | — | PASS (2 agents) | PASS |

## 8. Blockers, environment notes, resources

- **B1** Local Demo infinite recursion — **fixed** (lead, commit `961b40f`).
- **B2** workspace `Cargo.lock` iroh 1.7.0 breaks in-process relay auth — **fixed** (iroh/iroh-relay/iroh-dns pinned to 1.5.0, commit `a594bf9`).
- No IPv6 on host: Sweettest drops the admin WS (§3); real processes use Agent 1's LD_PRELOAD shim (`ipv6Shim=true`).
- Conductor DBs are SQLCipher-encrypted → raw disk scans of DB files cannot prove absence (§4).
- `HOME=/root` while binaries live in `/home/user/.hc-tools/bin` → always set `HOLOCHAIN_BIN_DIR`.
- QA added `holochain_trace = "=0.7.2"` to `tests/sweettest/Cargo.toml` (RUST_LOG diagnostics) → one
  dependency line in the shared `Cargo.lock`. No integrity/DNA files touched; DNA hash unchanged.
- Resources: first Sweettest compile 11 min 13 s; iroh-pin rebuild 3 min 13 s; `target/sweettest` ≈ 5.1 GB,
  `target/qa-probe` 282 MB; peak RAM well under 15 GB (`free`: ≥ 6 GB free during runs); disk 32 % used.
- CI workflow (`.github/workflows/trailmesh.yml`): typecheck + unit + build
  job and a holochain job (setup, fmt, `npm run holochain:test`). First GitHub run passed 2026-12-30 (38 min, empty caches).
- `cargo fmt --check`: clean for every crate except `trailmesh_integrity`. That crate is
  deliberately left unformatted: reformatting it changed the integrity WASM (sha256
  `4b3d36…` → `c67456…`) and would change the DNA hash. It was reverted and rebuilt
  byte-identical, and the CI fmt step excludes it.
- Integrity unit tests: `cargo test -p trailmesh_integrity --lib` → 21 passed.

## 9. Not executed
- Multi-device and identity recovery: out of scope.
- Disk-level proof that private content is absent from peers' databases: inconclusive (encrypted DBs).
