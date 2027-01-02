# TrailMesh architecture

Owner: lead architect. Companion documents: `API_CONTRACT.md` (wire contract),
`SECURITY_MODEL.md` (threat model, data classification), `DEVELOPMENT_SETUP.md` (commands).

## 1. Layers

```
React UI (pages, components)                      unchanged look; gated by real connection state
  └─ FitnessRepository (interface)                src/repositories/FitnessRepository.ts
       ├─ LocalFitnessRepository                  Local Demo Mode: IndexedDB `trailmesh_local_v1`, seed data
       └─ HolochainFitnessRepository              Network Mode
            ├─ src/holochain/connection.ts        session broker → AppWebsocket, signing, reconnect, signals
            ├─ src/holochain/mappers.ts           snake_case wire DTOs ↔ camelCase domain, µs ↔ ms, hashes
            ├─ src/privacy/publication.ts         sanitise + privacy-zone masking before ANY summary is sent
            ├─ src/privacy/outgoingGuard.ts       last-line check: no telemetry/secrets in payloads
            └─ src/privacy/NetworkVault.ts        device-local raw telemetry + zones, per agent identity
                 │  authenticated app WebSocket (origin-restricted, single-use token,
                 │  assigned cap grant for listed functions, Ed25519-signed zome calls)
                 ▼
Holochain conductor 0.7.2 (one per device/agent; Lair keystore in-process)
  └─ hApp `trailmesh` → DNA role `trailmesh`
       ├─ integrity  trailmesh_integrity          entry/link types + deterministic validation
       └─ coordinators activities · profiles · social · clubs
            ▼
Source chains (each agent) + DHT (public entries, links, action metadata) ⇄ other peers
            (kitsune2 networking; dev: project-owned loopback bootstrap + relay)
```

## 2. Key decisions

| # | Decision | Why |
|---|---|---|
| D1 | One integrity zome, four coordinators | Cross-type validation (kudos/comments must target a `PublicActivity`) compares entry types within one `EntryTypes` enum; single DNA-hash change point. The suggested four integrity zomes would need cross-zome index lookups in validation. |
| D2 | Public and private activities are **different entry types** | A visibility field on a public entry is not confidentiality. `PrivateActivity` is a private entry: content stays on the author's chain; only action metadata is published. |
| D3 | `followers` shared only as ciphertext in a second DNA; `club` fails closed | Content is encrypted for approved followers in the `sharing` role (`docs/PRIVATE_SHARING.md`), so the TrailMesh DNA hash does not change. Without it the activity is stored private and labelled `restricted_unavailable`. Never downgraded to public. |
| D4 | Raw telemetry never on the chain | Raw GPS/HR/power/cadence and original files stay in the device-local Personal Data Vault (IndexedDB, optional AES-GCM), isolated per DNA + agent and separate from demo data. Private entries are not backups and would still expose size/timing metadata. |
| D5 | Identity = original Create hash; updates always reference it | Deterministic latest-version rule `(timestamp, action hash)`; optimistic concurrency with `previous_action_hash`. |
| D6 | Visibility-class change = replace | Entry type cannot change on update; the old record is deleted (links withdrawn), a new one created; the UI follows a local redirect. Previously published content may remain with peers (documented). |
| D7 | Day-bucketed discovery + sharded directories | No unbounded global anchor: activities indexed per `started_at` day; profiles/clubs over 16 shards; tags carry sport + start time so filtering happens before entry fetches. |
| D8 | DTOs outside the integrity crate (`trailmesh_api`) | API evolution must not change the DNA hash. Coordinators return `RecordMeta` computed from signed actions, never caller-supplied author/time. |
| D9 | Browser never touches the admin API | A Node-side dev session broker (Vite middleware, loopback + Origin + custom header checks) attaches an origin-restricted app interface, grants an assigned capability to a browser-generated signing key for exactly the UI's listed functions, and issues a single-use token. The browser's private signing key never leaves it. |
| D10 | Real-conductor testing with Sweettest + separate processes | Tryorama is not maintained for 0.7. Sweettest covers validation and multi-conductor scenarios; real `holochain` processes + `@holochain/client` cover the network path the UI uses. |
| D11 | Holochain binaries built from crates.io | The Holonix binary cache is not reachable in this environment; `npm run holochain:setup` installs pinned versions with `cargo install --locked`. |

## 3. Data flows

**Publish (public):** form/import → raw track to `NetworkVault` → `buildPublicationPayload`
(privacy zones, segment splitting, hideMap/hideBiometrics stripping, limits) → user confirms the
publication dialog (`confirmPublic`) → `assertSafeOutgoingPayload` → `activities.create_activity`
→ `PublicActivity` + `AgentToPublicActivities` + `ActivityDayBucket` links → integrity validation
on every authority.

**Private / restricted:** same sanitiser (limits) → `PrivateActivity` private entry, no links. Followers-only with
sharing on: also `sharing.publish_sealed` after confirmation and the outgoing guard.

**Read:** feeds via `list_my_activities` (source chain), `get_following_feed` (follow links →
author links), `list_recent_public_activities` (day buckets) → batch social summaries + profiles.

**Social:** follows, kudos and comment-index links are authored by the acting agent; nobody
writes to another agent's source chain. Counts are deduplicated per author.

## 4. Runtime topologies

- **Development (Linux):** `npm run holochain:dev` → one loopback bootstrap/relay, three
  conductors (Alice, Bob, Charlie) with isolated data + keystores, same network seed, Vite on
  127.0.0.1 with the session broker. The UI picks an agent label.
- **Future desktop (Windows/macOS/Linux):** a desktop shell bundles `holochain` + Lair, runs
  the same broker logic natively and injects session credentials into its webview; public
  bootstrap/relay (or community-run ones) replace the loopback services. Not built in this phase.
- **Mobile app** (`src-tauri/`, `docs/MOBILE.md`): one app process holds the WebView and the
  conductor. There is no broker or admin interface; `src/holochain/session.ts` gets its session from
  native code, which also signs the zome calls.
- **Browser-only preview (e.g. AI Studio):** Local Demo Mode only; Network Mode shows a
  truthful disconnected state.

## 5. Scalability and extension points
Day buckets can be refined (per sport/region), shards increased via a new DNA version; clubs
can graduate to cloned DNAs (`clone_limit`) for membrane-controlled networks;
segments/leaderboards/routes would be new public entry types indexed like activities.
See the roadmap in `IMPLEMENTATION_STATUS.md`.
