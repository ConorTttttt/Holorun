# Agent 5 (frontend integration) plan

Scope: `src/holochain/`, `src/repositories/{Holochain,Local}FitnessRepository.ts`, `AppContext.tsx`,
`src/pages/*`, `src/components/*` (not PrivacyZonesManager), `App.tsx`, `main.tsx`, `index.html`.

## Module layout (`src/holochain/`)
- `contract.ts` — dependency-free wire types (snake_case), app/role/zome constants,
  `UI_CALLABLE_FUNCTIONS` (== `trailmesh_api::UI_CALLABLE_FUNCTIONS`), `ZomeFunctionMap`.
- `mappers.ts` — pure conversions: µs↔ms, hash↔branded B64, ActivityRecord↔HolochainRecord
  (route.segments ↔ publicRouteSegments + flattened publicRoutePoints), profiles (merge prefs,
  defaults for others), comments, kudos, clubs, signals. No I/O; unit-testable.
- `errors.ts` — `TrailMeshNetworkError{code}`; `toNetworkError(err)` parses `TM_ERR:<CODE>` /
  `TM_INVALID:<CODE>` (→ VALIDATION_FAILED), maps client error names (InvalidTokenError,
  ConnectionError, timeouts…) to typed codes; everything else CONDUCTOR_ERROR, generic text.
- `session.ts` — dev-broker client: `GET /__trailmesh/agents`, `POST /__trailmesh/session`
  (signing key generated in browser; cap secret + key pair memory-only).
- `connection.ts` — `HolochainConnection`: state machine idle/connecting/connected/
  reconnecting/disconnected/error, connect timeout, socket-close detection, bounded exponential
  backoff (fresh session per attempt), app-info compatibility check (role/cell/agent),
  signal → listener, lastConnectedAt/lastActivityAt, generation token, `close()`.

## Repository
- `HolochainFitnessRepository` implements every `FitnessRepository` method via typed
  `call(zomeFn, payload)` → `assertSafeOutgoingPayload` → `callZome`; vault delegation to
  Agent 4's `NetworkVault` (opened per dnaHash+agent); publication via
  `buildPublicationPayload`; `CONFIRMATION_REQUIRED` guard; no fabricated data.
- `LocalFitnessRepository` gains v0.3 methods with local semantics.

## UI
- `AppContext`: real identity/profile in network mode, connection state, runtime agent
  selector (localStorage), reconnect, request-generation counter against stale results.
- Pages gate on `isNetworkReady` (connected) instead of `backendMode`; disconnected state
  shows real status/error code + Reconnect. Settings network panel; publish confirmation
  dialog; restricted-sharing + deletion-retention notices; network profile creation form.
