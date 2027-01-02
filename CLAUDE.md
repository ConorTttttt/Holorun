# CLAUDE.md — TrailMesh (privacy-first, peer-to-peer fitness on Holochain)

This file governs the whole repository (TrailMesh lives at the repository root).

## Architecture (one paragraph)
React/TypeScript UI → `FitnessRepository` interface → `HolochainFitnessRepository`
(`@holochain/client` 0.21.2) → authenticated, origin-restricted **app** WebSocket on a local
conductor → DNA `trailmesh` (one integrity zome `trailmesh_integrity`, coordinators
`activities`, `profiles`, `social`, `clubs`) → source chains + DHT → other peers.
Raw telemetry takes a separate path: import → device-local Personal Data Vault (IndexedDB,
optional AES-GCM) → privacy filtering → explicitly confirmed sanitised summary → DHT.
Local Demo Mode (`LocalFitnessRepository`, IndexedDB seed data) stays isolated.
The mobile app (`src-tauri/`, own Cargo workspace) runs the conductor in-process: `docs/MOBILE.md`.
Details: `docs/ARCHITECTURE.md`, contract: `docs/API_CONTRACT.md`, security: `docs/SECURITY_MODEL.md`.

## Pinned versions (verified on crates.io / npm, 2026-12-11)
holochain + hc (holochain_cli) **0.7.2**, hdk **=0.7.2**, hdi **=0.8.2**,
holochain_serialized_bytes **=0.0.57**, @holochain/client **0.21.2**,
kitsune2_bootstrap_srv **0.5.4**, Rust **1.97.0** (`rust-toolchain.toml`), Node 22.
Verify APIs against the installed sources (`~/.cargo/registry/src/*/hdk-0.7.2`, `hdi-0.8.2`,
`holochain-0.7.2`, `node_modules/@holochain/client`) — never from memory. HDI 0.8 uses
`TypedAction<…Data>` and `Action { header, data }`; most online examples are obsolete.

## Commands (run at the repository root)
```bash
bun install --frozen-lockfile     # npm install fails on a pre-existing esbuild peer conflict
npm run holochain:setup           # check/install toolchain + holochain/hc/bootstrap binaries
npm run holochain:build           # zomes -> WASM (reproducible flags, scripts/build-zomes.sh)
npm run holochain:pack            # WASM -> workdir/trailmesh.dna -> workdir/trailmesh.happ
npm run holochain:dev             # bootstrap/relay + Alice/Bob/Charlie conductors + Vite UI
npm run holochain:test            # Sweettest (Rust) + real-conductor multi-agent tests (TS)
npm run lint                      # tsc --noEmit
npm run test:unit                 # TypeScript unit/contract/privacy tests (vitest)
npm run build                     # Vite production build
npm run android:build -- --target aarch64   # test APK; needs the packed hApp, see docs/MOBILE.md
```
Binaries are looked up in `$HOLOCHAIN_BIN_DIR`, then `~/.hc-tools/bin`, then `PATH`, and
their versions are asserted (0.7.2). Use `CARGO_BUILD_JOBS=2` when several agents build.
Use `cargo check -p <crate> --target wasm32-unknown-unknown` for quick zome checks; only the
QA agent builds `tests/sweettest` (it compiles the whole conductor).

## Coding standards
- Rust: `cargo fmt`; no `unwrap()`/`expect()` in zome code; typed `TM_ERR:`/`TM_INVALID:` errors
  (API contract §8); bounded inputs; no unbounded global anchors.
- TypeScript: strict; no `any` in new code; no fabricated hashes/records/peer data in
  Network Mode; never log or display raw conductor errors (they can contain cap secrets).
- Keep changes targeted. Do not redesign the existing UI.

## Privacy rules (non-negotiable)
1. Raw GPS, per-sample HR/power/cadence, original files, privacy-zone coordinates, vault
   salts/keys/passphrases never enter an entry, link, signal, log or network payload.
2. Only `PublicActivity` content is public, and only after explicit user confirmation.
3. `followers`/`club` visibility is never silently downgraded to public. `followers` content may
   leave the device only as an encrypted copy for approved followers, after explicit user
   confirmation (`docs/PRIVATE_SHARING.md`). Otherwise, and always for `club`, it fails closed
   (private entry, `restricted_unavailable`).
4. UI filtering is not access control; integrity validation enforces authorship.
5. Deletion withdraws discovery links and marks records deleted; it cannot erase copies other
   peers already hold. Say so wherever deletion or visibility changes are offered.
6. Admin interfaces bind to loopback and are only used by Node-side dev tooling, never by
   browser code.

## DNA-hash tripwire
Any change under `dnas/trailmesh/zomes/integrity/`, to `dna.yaml`, integrity dependencies or
build flags changes the DNA hash (splits the network). Call it out in commits and reports;
keep DNA changes in separate commits from UI/test changes.
`dnas/sharing/` has its own hash: once released, changing its integrity zome splits that network.
Formatting counts: `wasm_error!` embeds source line numbers, so running rustfmt on
`trailmesh_integrity` changes the integrity WASM (verified 2026-12-11). Never run
`cargo fmt --all`; format other crates with `cargo fmt -p <crate>`.

## Agent responsibilities and file ownership
| Agent | Owns |
|---|---|
| Lead architect | `CLAUDE.md`, `docs/ARCHITECTURE.md`, `docs/API_CONTRACT.md`, `docs/IMPLEMENTATION_STATUS.md`, `Cargo.toml` (workspace), `crates/trailmesh_api/`, integrity `lib.rs` + `types.rs` + entry structs, `src/domain/types.ts`, `src/repositories/FitnessRepository.ts`, `package.json` (others request script/dependency changes) |
| 1 Infrastructure | `rust-toolchain.toml`, `.cargo/`, `dnas/trailmesh/dna.yaml`, `happ/`, `scripts/` (except `scripts/test-*` owned by QA), `vite.config.ts` dev-session plugin, `docs/DEVELOPMENT_SETUP.md` |
| 2 Activity engine | validation bodies in `integrity/.../activity.rs`, `coordinator/activities/` |
| 3 Social | validation bodies in `integrity/.../{profile,social,club}.rs`, `coordinator/{profiles,social,clubs}/` |
| 4 Privacy & security | `src/privacy/`, `src/domain/privacyZones.ts`, `src/domain/vaultCrypto.ts`, `src/components/PrivacyZonesManager.tsx`, `docs/SECURITY_MODEL.md`, security review of all agents |
| 5 Frontend integration | `src/holochain/`, `src/repositories/{HolochainFitnessRepository,LocalFitnessRepository,AppContext}.tsx?`, `src/pages/`, other `src/components/` |
| 6 QA | `tests/`, `scripts/test-*`, `.github/workflows/trailmesh*.yml`, `docs/TEST_REPORT.md`, vitest config |

Shared-file changes go through the owner. Contract changes go through the lead and are
announced to every agent. Never commit `.dev/`, keys, tokens, conductor data, `target/`,
`workdir/*.dna|*.happ`, `node_modules/` or personal activity data. No destructive git
operations; never push, publish or deploy.
