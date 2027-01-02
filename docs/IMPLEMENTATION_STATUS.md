# TrailMesh — implementation status

Last updated: 2026-12-30. Status words: **Done (verified)** = executed and
observed here; **Done (unverified)** = implemented, not executed; **Partial**; **Blocked**;
**Not started**. Nothing is marked verified without a recorded command and result. Full test
evidence: `docs/TEST_REPORT.md`.

## How the work was organised
Agent Teams tooling was not available in this environment, so the six specialists ran as
parallel background subagents. Each one submitted a plan (`docs/agent-plans/`), which the lead
reviewed before implementation. The lead owned the contract (`docs/API_CONTRACT.md`,
`crates/trailmesh_api`), integrity entry/link types, shared TS types and all commits. Several
agents were interrupted by API rate limits and resumed. QA's final pipeline run and the B1/B2
fixes were completed by the lead.

## Phase 0 — audit and preparation
| Task | Status | Evidence |
|---|---|---|
| Inspect existing source | Done (verified) | Lead read domain, repositories, pages |
| Baseline frontend typecheck/build | Done (verified) | `bun install --frozen-lockfile`; `tsc --noEmit` exit 0; `vite build` OK |
| Pre-existing failure: `npm install` | Recorded, not fixed | ERESOLVE: vite 8.4 peerOptional esbuild ^0.27/^0.28 vs root esbuild ^0.25. Use bun. |
| Version compatibility | Done (verified) | crates.io: holochain 0.7.2, hdk 0.7.2, hdi 0.8.2, holochain_cli 0.7.2; npm: @holochain/client 0.21.2 |
| Holonix/cachix | Blocked → worked around | `holochain-ci.cachix.org` refused by the sandbox proxy; binaries built with `cargo install --locked` from crates.io |

## Phase 1 — backend (DNA)
| Feature | Status | Evidence |
|---|---|---|
| Rust workspace, toolchain 1.97.0, reproducible WASM build | Done (verified) | `npm run holochain:build`; WASM byte-identical when built from a path with spaces |
| DNA + hApp packing | Done (verified) | `npm run holochain:pack` → `workdir/trailmesh.dna`, `trailmesh.happ`; DNA hash `uhC0kdQOWS-tE2XlDF4u7qnOhVezxFkEhi3lYuDCNlcCpLmtYKcCW` (no network seed) |
| Activities: create/read/update/delete, version history, latest-version rule, stale-update detection, visibility-class replacement | Done (verified) | Sweettest S2, S3, S3b, S13; real-process S2, S3 |
| Activity validation (bounds, route limits, `hide_map`/`hide_biometrics`, authorship) | Done (verified) | Sweettest `validation` 58/58; integrity unit tests 21/21 |
| Discovery indexes (day buckets, author index, sharded directories) | Done (verified) | Sweettest S2/S7/S13 feeds; real-process S2/S7 |
| Profiles + private preferences | Done (verified) | Sweettest S1; real-process S1; browser e2e |
| Follow/unfollow, following/community/mine feeds | Done (verified) | Sweettest S7; real-process S7 |
| Kudos (dedupe, remove) and comments | Done (verified) | Sweettest S5, S6; real-process S5, S6; browser e2e |
| Clubs (create, update, join, leave, directory, member count) | Done (unverified at network level) | Coordinator compiles and passes clippy; no multi-agent club scenario was executed |
| Followers/club visibility fails closed (`restricted_unavailable`) | Done (verified) | Sweettest S9 |
| Private profile, follow requests and followers-only activities | Implemented, **no security review yet** | `docs/PRIVATE_SHARING.md` (tests listed there) |
| Ownership from action authorship (coordinator + raw integrity writes) | Done (verified) | Sweettest `authorship` S4 14/14 (probe coordinator performs raw writes) |
| Private entries never served to other agents | Done (verified at API level) | Sweettest S8; real-process S8 API checks. On-disk scan inconclusive: conductor DBs are encrypted |
| Deletion withdraws discovery links | Done (verified) | Sweettest S13. Previously replicated copies cannot be erased; stated in UI and docs |

## Phase 2 — runtime and infrastructure
| Feature | Status | Evidence |
|---|---|---|
| `npm run holochain:setup` | Done (verified) | Checks toolchain; installs/asserts holochain, hc 0.7.2, kitsune2-bootstrap-srv 0.5.4 |
| `npm run holochain:dev`: loopback bootstrap/relay + Alice/Bob/Charlie conductors + Vite | Done (verified) | 3 distinct agent keys, same DNA hash, peers discovered; TCP listeners on 127.0.0.1 only |
| Dev session broker (assigned cap grant, single-use token, Origin/Host checks, grant revocation) | Done (verified) | Broker e2e 26/26 (Agent 1) |
| No-IPv6 kernel workaround | Done (dev/test only) | `LD_PRELOAD` shim, applied automatically when IPv6 is absent |

## Phase 3 — privacy and security
| Feature | Status | Evidence |
|---|---|---|
| Publication sanitiser + explicit confirmation | Done (verified) | Unit tests; browser e2e uses the publish-confirmation dialog |
| Average HR/power/cadence hidden by default on public activities; opt-in in the publish step | Done (verified, unit) | `publication`, `networkVault`, `localRepository` and `holochainRepositoryPayloads` tests (mock transport); not run against a real conductor |
| Outgoing payload guard | Done (verified) | Unit 33 tests; repository payload tests (S11 mock transport) |
| Privacy zones (masked centre, effective radius, route split) | Done (verified) | Unit tests; real-process S10: closest approach 405–410 m for a 300 m zone |
| First-time setup guide, required once per network identity before anything can be shared | Done (verified) | `setupGuide` unit tests; browser e2e 19/19 (2026-12-30): two real conductors, with and without a zone |
| Network vault (per DNA+agent IndexedDB, AES-GCM, PBKDF2 600k, fail closed) | Done (verified, unit) | `networkVault.test.ts` |
| Production CSP | Done (verified) | Production build visited in headless Chromium: 0 CSP violations (`docs/SECURITY_MODEL.md` §12) |
| Bundled fonts, no Google Fonts (M2) | Done (verified) | Production build in headless Chromium: both fonts load from the app, no Google requests; `bundledFonts.test.ts` |
| Third-party map tiles | Open | M1 documented residual risk |

## Phase 4 — frontend integration
| Feature | Status | Evidence |
|---|---|---|
| `HolochainFitnessRepository` replaces the stub | Done (verified) | Browser e2e Network Mode 10/10 against real conductors |
| AppContext, pages, publish/restricted/deletion notices | Done (verified) | tsc clean; browser e2e |
| Network status in Settings (real agent key, DNA hash, connection state) | Done (verified) | Browser e2e asserts `uhCAk…`/`uhC0k…` from the live conductor |
| Import from a plugged-in device folder (File System Access API, Chrome/Edge) | Partial | `tests/unit/deviceFolder`; exercised in Chromium against a simulated folder in Local Demo Mode (2026-12-30). Not tried with a real watch, a real folder picker or Network Mode |
| Save and restore backups (activities, raw tracks, hidden averages, privacy zones, training settings, muted/blocked athletes; optional profile, units and goals; optional file password) | Done (verified) | `tests/unit/repositories/backupRestore.test.ts`; browser e2e: exported by Alice, restored by Bob on a second real conductor with the password-protected file opened there too (2026-12-30, 21/21). No DNA change |
| Local Demo Mode | Done (verified after fix) | QA bug B1 (infinite recursion in `syncStatus.ts`) fixed by lead; regression test added; production build renders all pages |
| Training calendar, heart-rate/power zones, training load; settings kept in the vault | Done (verified in Local Demo; Network Mode unit only) | 2026-12-30: `tests/unit/domain/training.test.ts`, `tests/unit/privacy/trainingSettings.test.ts`; production build driven in headless Chromium (desktop light/dark, 375 px, vault locked). No DNA change |

### Added after v0.3
| Feature | Status | Evidence |
|---|---|---|
| Planned and repeating workouts, kept in the vault; ticked off by matching activities; in backups | Done (verified in Local Demo; Network Mode unit only) | 2026-12-30: `tests/unit/domain/plannedWorkouts.test.ts`, `tests/unit/privacy/plannedWorkouts.test.ts`, `backupRestore.test.ts`; production build driven in headless Chromium (desktop, 375 px, GPX import, vault locked). No DNA change |
| Mute and block (device-local, no DNA change) | Done; not run against a real conductor | `tests/unit/privacy/hiddenAthletes.test.ts`; Local Demo checked in a browser |

## Mobile app (Android first)
How it works and how to build it: `docs/MOBILE.md`. No DNA change.

| Feature | Status | Evidence |
|---|---|---|
| Android app package | Done (verified) | CI builds aarch64 and x86_64 test APKs; the x86_64 one was installed and used on an Android 14 emulator, 2026-12-30 ([run](https://github.com/ConorTttttt/Holorun/actions/runs/52846328069)) |
| Conductor 0.7.2 inside the app: identity, data and wrong-passphrase refusal across restarts | Done (verified) | `cargo test -p trailmesh_runtime` on Linux with compiled zomes |
| The same with interpreted zomes, as iOS requires | Done (verified on Linux only) | Same tests with `wasm-interpreter`, on Linux, not on an iPhone |
| Record with GPS, screen off, app killed, save as private activity | Done (verified on an emulator) | `RecordingStoreTest` 4/4; `tests/unit/mobile` 11/11; `tests/mobile/android-smoke.ts` on an Android 14 emulator |
| First launch | Works, slow | 85 s until usable on the CI emulator (20 s to start Holochain, the rest compiling zomes); 8 s after that |
| Use on a real phone (battery, GPS accuracy, vendor task killers) | Not started | |
| Phones reaching each other | Blocked | Needs a bootstrap server and a relay chosen by the owner |
| iPhone app | Not started | Needs Swift versions of `src-tauri/device`, a Mac and an Apple Developer account |

## Phase 5 — QA
| Suite | Result (executed here, 2026-12-11) |
|---|---|
| `npm run holochain:test` (build, pack, probe, Sweettest, real-process) | **exit 0**, all 5 stages PASS |
| Sweettest: validation / authorship S4 / multi_agent S1–S13 / transport smoke | 58/58, 14/14, 13/13, 3/3 |
| Real-process multi-agent (3 `holochain` processes, loopback bootstrap/relay) | 8/8 |
| Browser e2e (real UI, 2 conductors + Local Demo + mobile) | 16/16 |
| Unit/contract/privacy (vitest) | 121/121 |
| Integrity unit tests | 21/21 |
| `tsc --noEmit`, `vite build` | clean |
| CI workflow (GitHub Actions) | passing; [first run](https://github.com/ConorTttttt/Holorun/actions/runs/52644736894) 2026-12-30, same DNA hash as local builds |

Details: `docs/TEST_REPORT.md`.

## Known limitations
- Followers/club sharing is not implemented (fails closed to private). Needs encrypted
  sharing or private membranes (roadmap).
- Actions (authorship, timing, entry type) of private entries are public metadata.
- Deletion cannot erase copies held by other peers.
- Blocking hides an athlete on this device only; it cannot stop them reading or commenting.
- kitsune2 0.5.4's iroh endpoint binds UDP on 0.0.0.0 (no option).
- Online map tiles are opt-in and off by default (M1); without them, privacy
  zones are set by typing coordinates.
- The production build has no conductor session broker: it needs a launcher (Holochain
  Launcher / Kangaroo) to provide app-websocket credentials. Not packaged.
- Device import reads a folder the user picked, only while TrailMesh is open and visible, and
  only in browsers with `showDirectoryPicker` (not Firefox or Safari, which get multi-file
  selection). Many newer watches connect by MTP and may not be selectable as a folder.
- Folder imports are always private and leave the shareable route off the entry. In Network Mode
  the repository still adds the zone-masked route to the private entry, as for manual imports.
- Account sync (Garmin Connect, Wahoo, ...) and Bluetooth sync are not built.

## Roadmap
1. Private sharing: outside security review, then club sharing (still `restricted_unavailable`).
2. Packaging: Kangaroo/Launcher webhapp, production session handling, signed releases.
3. Downloadable regional maps so browsing reveals no location (M1).
4. Multi-agent club scenarios in Sweettest and real-process suites.
5. Membrane proofs or rate limits against spam (L7); moderation tooling.
6. Test folder import with real devices; a desktop shell could watch without an open page.
   Account sync is out of v1.0 (owner decision, 2026-12-30).
7. Cross-device identity and key recovery (owner decision).
