# Agent 1 (infrastructure) plan

Scope: `rust-toolchain.toml`, `.cargo/`, `dnas/trailmesh/dna.yaml`, `happ/happ.yaml`,
`scripts/` (not `scripts/test-*`), `vite.config.ts` (dev-session plugin), `docs/DEVELOPMENT_SETUP.md`.

1. `scripts/build-zomes.sh` — adapt the proven OpenWeb Studio script: `cargo build --release
   --target wasm32-unknown-unknown -p trailmesh_integrity -p activities -p profiles -p social
   -p clubs`, `CARGO_ENCODED_RUSTFLAGS` = getrandom custom cfg + `--remap-path-prefix` for
   CARGO_HOME (/cargo) and the checkout (/src); `CARGO_BUILD_JOBS` default 2; never tests/sweettest.
2. Manifests — generate the reference format with `hc dna init` / `hc app init` 0.7.2 in the
   scratchpad, then write `dnas/trailmesh/dna.yaml` + `happ/happ.yaml` in that exact format.
   `scripts/pack.sh`: `hc dna pack` → `workdir/trailmesh.dna`, `hc app pack` →
   `workdir/trailmesh.happ`, print DNA hash (`hc dna hash` if 0.7.2 has it, verified via --help).
3. `scripts/lib/tools.ts` — resolve binaries ($HOLOCHAIN_BIN_DIR → ~/.hc-tools/bin → PATH),
   assert `--version` (holochain/hc 0.7.2, kitsune2-bootstrap-srv 0.5.4).
4. `scripts/setup.ts` — check node ≥ 22, rustc 1.97.0, wasm target, binaries/versions,
   `node_modules/@holochain/client` = 0.21.2; install missing binaries with
   `cargo install --locked --root ~/.hc-tools` (prints the command first).
5. `scripts/lib/dev-runtime.ts` (process mgmt, conductor config, ports — adapted from the proven
   reference) + `scripts/lib/network.ts` (stable public API, documented header):
   `startDevNetwork({agents, happPath, networkSeed?, runDir?})`, per-agent handles with
   stop/restart, `disconnect/reconnect(label)` = stop/restart that conductor (same data dir
   + passphrase), `openAppSession(handle, {origin, functions})`.
   Admin origin is a non-browser string; config written by us (never `hc sandbox generate`).
6. `scripts/dev.ts` — build+pack if missing, start network, write `.dev/runtime.json` (0600,
   no secrets), start Vite on 127.0.0.1 with the session plugin (`--no-ui`, `--agents`).
7. `scripts/vite-plugin-trailmesh-session.ts` — `POST /__trailmesh/session`,
   `GET /__trailmesh/agents` exactly per the lead's protocol; loopback/Host/Origin/header
   checks, rate limit, typed error codes; registered in `vite.config.ts` for `serve` only when
   the runtime file exists. Functions from `src/holochain/contract.ts` `UI_CALLABLE_FUNCTIONS`
   when present, otherwise parsed from `crates/trailmesh_api/src/lib.rs`.
8. `docs/DEVELOPMENT_SETUP.md` — prerequisites, commands, trust boundaries, troubleshooting,
   future Windows/macOS packaging (marked future work).

Verification: run build-zomes, pack, `tsc` on scripts, `scripts/dev.ts --no-ui` with 3 agents
(3 distinct keys, same DNA hash), plugin request test against a running Vite; stop everything.
