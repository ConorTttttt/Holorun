# TrailMesh development setup

Owner: Agent 1 (infrastructure). Linux first; macOS/Windows notes are at the end and are
**future work**. All commands run at the repository root.

## 1. Prerequisites

| Tool | Version | Notes |
|---|---|---|
| Node.js | 22.x | `node --version` |
| bun | any recent | only for `bun install --frozen-lockfile` (npm install fails on a pre-existing peer conflict) |
| rustup + Rust | 1.97.0 | pinned in `rust-toolchain.toml`; rustup installs it and the `wasm32-unknown-unknown` target on first use |
| C compiler (`cc`) | any | needed to compile holochain from source, and the IPv4 fallback shim on hosts without IPv6 (§6) |
| holochain | 0.7.2 | installed by `npm run holochain:setup` |
| hc (holochain_cli) | 0.7.2 | installed by `npm run holochain:setup` |
| kitsune2-bootstrap-srv | 0.5.4 | installed by `npm run holochain:setup` |

The binaries are looked up in `$HOLOCHAIN_BIN_DIR`, then `~/.hc-tools/bin`, then `PATH`
(`scripts/lib/tools.ts`, `scripts/pack.sh`). Their `--version` output is checked, and a wrong version is an
error. The global `holochain`/`hc` 0.7.0 or 0.7.1 that some machines have is never used silently.

## 2. Commands

```bash
bun install --frozen-lockfile
npm run holochain:setup          # checks node, @holochain/client 0.21.2, rustc 1.97.0, wasm target,
                                 # binaries + versions; installs missing binaries with
                                 # cargo install --locked --root ~/.hc-tools <crate>@<version>
                                 # (holochain takes 10–30 min). `tsx scripts/setup.ts --check` = check only.
npm run holochain:build          # scripts/build-zomes.sh -> target/wasm32-unknown-unknown/release/*.wasm
npm run holochain:pack           # scripts/pack.sh -> workdir/trailmesh.dna, workdir/trailmesh.happ + DNA hash
npm run holochain:dev            # bootstrap/relay + alice, bob, charlie conductors + Vite UI on 127.0.0.1
npx tsx scripts/dev.ts --no-ui                 # network only (for tests)
npx tsx scripts/dev.ts --agents alice,bob      # fewer agents; --port 3000; --rebuild
npm run holochain:test           # owned by QA (scripts/test-holochain.sh)
```

`holochain:dev` builds and packs automatically if `workdir/trailmesh.happ` is missing. After
zome changes, run `npm run holochain:build && npm run holochain:pack`, or pass `--rebuild`.
Press Ctrl+C once for a graceful stop of everything the script started. A second Ctrl+C
forces it.

### Reproducible builds (DNA-hash tripwire)
`scripts/build-zomes.sh` builds only the zome packages (`trailmesh_integrity`, `activities`,
`profiles`, `social`, `clubs`), never `tests/sweettest`, with:
`cargo build --release --locked --target wasm32-unknown-unknown -p …` and
`CARGO_ENCODED_RUSTFLAGS` = `--cfg getrandom_backend="custom"`,
`--remap-path-prefix=<CARGO_HOME>=/cargo`, `--remap-path-prefix=<checkout>=/src`.
`CARGO_ENCODED_RUSTFLAGS` is used because the checkout path may contain spaces. It overrides
`.cargo/config.toml`, so both carry the getrandom cfg. `CARGO_BUILD_JOBS` defaults to 2.
Verified: a copy of the checkout under a path with spaces produced byte-identical WASM and the
same DNA hash. Changing these flags, `dna.yaml`, the integrity zome or its dependencies
changes the DNA hash: say so in commits and reports.

## 3. What runs where

```
browser tab (http://127.0.0.1:3000)
   │  POST /__trailmesh/session  (same-origin fetch; Origin + X-TrailMesh-Session checked)
   ▼
Vite dev server, 127.0.0.1:3000 ── session plugin (Node) ──admin ws (loopback, Origin
   │                                                        "trailmesh-dev-launcher")──┐
   │  app websocket ws://127.0.0.1:<app port> (allowed_origins = dev UI origin,        │
   │  single-use 30 s token, zome calls signed with an assigned cap grant)             ▼
   └──────────────────────────────────────────────────────────────▶ holochain (alice|bob|charlie)
                                                                     data: .dev/r/<id>/<label>/
                                                                     lair keystore in-process
                     kitsune2-bootstrap-srv 127.0.0.1:<port> (bootstrap + iroh relay) ◀──┘
```

| Process | Bind | Purpose |
|---|---|---|
| `kitsune2-bootstrap-srv` | TCP 127.0.0.1:random (HTTP bootstrap + relay), UDP 127.0.0.1:random (QUIC address discovery) | project-owned peer discovery and relay for this run only; no public service is contacted |
| `holochain` ×N | admin TCP 127.0.0.1:random; app TCP 127.0.0.1:random (attached on demand); iroh UDP 0.0.0.0:random (§7) | one conductor per agent, own data dir and keystore |
| Vite | TCP 127.0.0.1:3000 (or a free port) | UI + dev-session plugin |

`.dev/runtime.json` (mode 0600, deleted on exit) lists run id, DNA hash, network seed,
bootstrap URL, the admin Origin string, the UI origin and per-agent `{label, adminPort,
agentPubKey}`. It never contains passphrases, tokens, cap secrets or keys. Conductor logs are in
`.dev/r/<id>/<label>/conductor.log`. `.dev/` is git-ignored: never commit it.

### Node API for tests (`scripts/lib/network.ts`)
`startDevNetwork({ agents, happPath?, networkSeed?, runDir? })` returns per-agent handles
(`label, adminPort, adminWs, cellId, agentPubKey, dataDir, stop(), restart()`) plus
`disconnect(label)` / `reconnect(label)` / `stop()`. `openAppSession(handle, { origin,
functions })` returns `{ appWsUrl, token, cellId, capSecret, keyPair, signingKey, revoke() }` for
`AppWebsocket.connect`. Usage and semantics are in the file's header comment.
`disconnect` stops that agent's conductor process (a full offline period, not a two-sided
partition). `reconnect` restarts it with the same data dir and keystore: same agent key and
cell. App interfaces are not persisted by holochain 0.7.2, so open a new session after a
reconnect.

## 4. Trust boundaries (development)

- **Admin interfaces** bind to loopback only and accept only the Origin
  `trailmesh-dev-launcher`, which browsers cannot send. They are used by Node tooling (dev
  script, session plugin, tests) and never by browser code; admin ports are never sent to the
  browser. Any local process running as your user can still reach them. That is the
  standard Holochain dev trust model: the machine and the user account are trusted.
- **App interfaces** are attached per exact origin (no `*`, no lists) and require a
  single-use token that expires after 30 s. Zome calls must be signed by the key named in an
  `assigned` capability that lists exactly `UI_CALLABLE_FUNCTIONS`
  (`src/holochain/contract.ts`, which must equal `trailmesh_api::UI_CALLABLE_FUNCTIONS`;
  `dev.ts` warns on a mismatch). Unlisted functions are refused (verified).
- **Grant lifecycle** (security finding L3): the session plugin keeps at most one live grant
  per agent. Issuing a new session for an agent revokes that agent's previous grant
  (`revokeZomeCallCapability`), so an older tab acting as the same agent stops working.
  Outstanding grants are revoked when the dev server shuts down. `openAppSession` grants
  are tracked and revoked by `DevNetwork.stop()`, or earlier with `session.revoke()`.
  Revoked grants remain as (private) actions on the agent's source chain.
- **Session plugin** (`scripts/vite-plugin-trailmesh-session.ts`): loopback peers only,
  `Host` must be this server's `127.0.0.1:<port>` or `localhost:<port>` (DNS-rebinding defence),
  POST needs `Origin` = dev origin and `X-TrailMesh-Session: 1`, JSON only, ≤ 2 KiB body, 20
  sessions/min, typed error codes, never conductor error text. Vite's own `allowedHosts` check
  may reject a foreign `Host` first (plain-text 403). The page receives the cap secret: any
  script in the dev UI origin can act as the selected agent for the listed functions.
  Choosing an agent is a dev convenience, not authentication.
- **Bootstrap/relay** is a process this project starts, on loopback, per run, with a
  random network seed. The conductor config is written by `scripts/lib/dev-runtime.ts`.
  `hc sandbox generate` is never used because it writes public bootstrap/relay URLs. Plain
  HTTP to the relay is allowed only because it is loopback.
- Keystore passphrases are random per run, passed on stdin and never logged or stored.
  Restarting `holochain:dev` creates a new run, so old `.dev/r/<id>` data is not reused.
  Delete old run dirs whenever you like.

## 5. Future work: packaging for Windows and macOS (not implemented)

The Android app (`docs/MOBILE.md`) already embeds the conductor this way and is a starting point.

The browser-plus-Vite session broker is a development tool. A packaged app would more likely
be a desktop shell (for example Tauri via the `@holochain/client` Tauri transport, or
Electron) that:
- embeds `holochain` and Lair, picks its own loopback ports, and owns the keystore passphrase
  (OS keychain: macOS Keychain, Windows DPAPI/Credential Manager);
- injects app-interface credentials (token, signing key, cap secret) into the webview through
  IPC instead of HTTP, so no other local web origin can request a session;
- uses production bootstrap/relay infrastructure chosen by the project owner (open decision);
- ships signed binaries for each platform (notarisation on macOS, Authenticode on Windows),
  with the Windows-specific Lair and holochain build caveats checked at that time.
None of this exists yet, and nothing in `scripts/` should be shipped as a security architecture.

## 6. Hosts without IPv6

holochain 0.7.2 binds every websocket interface on IPv6 and IPv4. It falls back to IPv4-only
only when the IPv6 bind fails with `EADDRNOTAVAIL`. On kernels without IPv6 (some containers:
no `/proc/net/if_inet6`) the bind fails with `EAFNOSUPPORT` and the conductor panics with
`InterfaceError(IoError(... code: 97 ...))`. When Node cannot create an IPv6 socket,
`scripts/lib/dev-runtime.ts` compiles `scripts/lib/native/no-ipv6-fallback.c` once into
`.dev/shim/` and `LD_PRELOAD`s it for the conductors only. The shim rewrites that single errno
for AF_INET6 sockets so holochain takes its own IPv4-only fallback. `holochain:dev` prints a
line when the shim is active. Disable it with `TRAILMESH_IPV6_SHIM=off`. It is dev-only (Linux, glibc).

## 7. Troubleshooting

| Symptom | Fix |
|---|---|
| `holochain not found` / wrong version | `npm run holochain:setup`, or `export HOLOCHAIN_BIN_DIR=/path/to/bin`. Note that `~` is `$HOME`: if the binaries were installed for another home directory (for example `/home/user/.hc-tools/bin` while `HOME=/root`), set `HOLOCHAIN_BIN_DIR`. |
| `keystore socket path is N bytes (max 107)` | the checkout path is too long for Lair's Unix socket; pass a shorter `runDir` or move the checkout |
| conductor exits with code 101, log shows `code: 97` | no IPv6 on this host and the shim is disabled or failed to compile (§6) |
| `the lock file needs to be updated` during build | someone changed dependencies: run `cargo check` (or `cargo update -p <crate>`) to refresh `Cargo.lock`, then rebuild |
| UI shows `NETWORK_NOT_RUNNING` | `holochain:dev` is not running or `.dev/runtime.json` is stale; restart it |
| `CONDUCTOR_UNAVAILABLE` | that agent's conductor is stopped or restarting; see its `conductor.log` |
| `BAD_HOST` / `BAD_ORIGIN` | open the UI exactly at the printed `http://127.0.0.1:<port>/` (or `localhost:<port>`), not through a proxy or another hostname |
| `RATE_LIMITED` | more than 20 sessions/min; wait a minute (usually a reload loop in the UI) |
| peers do not see each other | all agents of one `holochain:dev` run share a seed; agents from different runs are on different networks by design |
| UDP listener on 0.0.0.0 | known kitsune2 0.5.4 limitation (the iroh endpoint has no bind-address option). For strict isolation run inside `unshare --user --map-root-user --net` |
