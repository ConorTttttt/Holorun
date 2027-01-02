# TrailMesh

Privacy-first, peer-to-peer social fitness on [Holochain](https://www.holochain.org/).
Activities, profiles, kudos, comments, follows and clubs live on each athlete's own source
chain and a shared DHT. There is no central server or database. Raw GPS and sensor data stay
in an on-device vault; only sanitised, explicitly confirmed summaries are published.

> Status: development build. The local three-agent network, tests and UI integration work;
> packaging for end users (Launcher/Kangaroo) and club-only sharing are not implemented yet, and
> followers-only sharing has not had a security review. See `docs/IMPLEMENTATION_STATUS.md`.

## Requirements
- Rust 1.97.0 with `wasm32-unknown-unknown` (pinned in `rust-toolchain.toml`)
- Node 22 and [Bun](https://bun.sh/) (`npm install` fails on a pre-existing esbuild peer conflict)
- Holochain 0.7.2 binaries (`npm run holochain:setup` checks or installs them)

## Quick start
```bash
bun install --frozen-lockfile
npm run holochain:setup   # holochain, hc 0.7.2 and kitsune2-bootstrap-srv 0.5.4
npm run holochain:build   # zomes -> WASM (reproducible)
npm run holochain:pack    # WASM -> workdir/trailmesh.dna -> workdir/trailmesh.happ
npm run holochain:dev     # loopback bootstrap/relay + Alice/Bob/Charlie conductors + UI
```
Open the printed URL and pick an agent in Settings to use Network Mode. Local Demo Mode runs
without any conductor (`npm run dev`).

## Tests
```bash
npm run lint              # tsc --noEmit
npm run test:unit         # unit / contract / privacy tests (vitest)
npm run holochain:test    # build, pack, Sweettest, real-process multi-agent network tests
npm run build             # production build (with Content-Security-Policy)
```
Browser end-to-end: `npx tsx tests/e2e/network-ui.e2e.ts` (needs a Playwright library and
Chrome; see `docs/TEST_REPORT.md`). CI runs all of these on every pull request.

## Documentation

- `docs/ARCHITECTURE.md`: layers, decisions and data flows
- `docs/API_CONTRACT.md`: zome functions, wire format and error codes
- `docs/SECURITY_MODEL.md`: threat model, privacy guarantees and review findings
- `docs/DEVELOPMENT_SETUP.md`: toolchain and local network details
- `docs/MOBILE.md`: the phone app, how to build it and what is missing
- `docs/TEST_REPORT.md`: what was tested and how
- `docs/IMPLEMENTATION_STATUS.md`: status, known limitations and roadmap
- `CLAUDE.md`: conventions for contributors and coding agents

## Privacy in one paragraph
Public activities are published only after you confirm a sanitised summary, with privacy zones
masking routes near places you protect. Private activities are private entries: other peers
see that an action happened (metadata) but never its content. Followers/club sharing is not
implemented yet and fails closed: such activities are kept private. Deleting a record withdraws
it from discovery, but copies already held by other peers cannot be erased.
