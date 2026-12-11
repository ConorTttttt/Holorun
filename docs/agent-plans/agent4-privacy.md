# Agent 4 plan — privacy, cryptography, security (final export names)

## `src/domain/privacyZones.ts` (existing exports unchanged; additions)
- `MASK_SHIFT_MAX_FRACTION = 0.55`, `MASK_SAFETY_MARGIN_METRES`
- `effectiveMaskRadiusMetres(zone: PrivacyZone): number` — r·(1+0.55)+margin (≥ r + actual shift): the
  disk of the configured radius around the TRUE point is always inside the masked disk.
- `isPointInsidePrivacyZone(lat, lng, zone)` now uses the effective radius (fixes the 0.45·r hole).
- `maskRouteToSegments(rawTrack: readonly GPSPoint[], zones: readonly PrivacyZone[], opts?: RouteMaskOptions): SegmentMaskResult`
  `{ segments: Array<Array<[lng,lat]>>; maskedPointCount; segmentsRemoved; privacyZoneApplied; retainedPoints: GPSPoint[] }`
  splits at zones, at chords crossing a zone, and at gaps (default > 300 s or > 250 m); ≤ 16 segments,
  ≤ 512 points, ≥ 2 points/segment, coordinates rounded to 5 dp.
- `applyPrivacyZones(...)` keeps its signature; result gains `publicRouteSegments`.

## `src/privacy/publication.ts`
- `buildPublicationPayload(entry: ActivityEntry, opts: { rawTrack?: readonly GPSPoint[]; zones: readonly PrivacyZone[] }): { summary: SanitisedSummary; report: PublicationReport }`
- `SanitisedSummary` = camelCase mirror of zome `ActivitySummary`; Option fields are `null`:
  `route: { segments } | null`, `avgHeartRateBpm|avgPowerWatts|avgCadenceRpm: number|null`, `sourceDevice: string|null`, `startedAt` in ms.
- `PublicationReport { maskedPointCount; segmentsRemoved; strippedFields: string[]; privacyZoneApplied; routeSource; truncatedFields: string[] }`
- `PublicationSanitiserError { code: 'INVALID_INPUT', field }` for non-finite/out-of-range numbers.
- Limits exported: `PUBLICATION_LIMITS`. Use for private summaries too.

## `src/privacy/outgoingGuard.ts`
- `assertSafeOutgoingPayload(fnName: string, payload: unknown): void` throws `UnsafeOutgoingPayloadError`
  (`code = 'UNSAFE_OUTGOING_PAYLOAD'`, `fnName`, `path`, `reason`; never echoes values).
- `redactForLog(value: unknown): unknown`

## `src/privacy/NetworkVault.ts` — interface exactly as specified by the lead, plus:
- `VaultScope`, `NetworkVault`, re-exported `VaultLockedError`, `InvalidVaultPassphraseError`, new `VaultIntegrityError`.
- `exportBundle(own, { includeTelemetry, includePrivacyZones? })` (zones default = includeTelemetry).
- Privacy zones ARE encrypted at rest when encryption is enabled: `listPrivacyZones`/`savePrivacyZone`
  throw `VaultLockedError` while locked (callers must then block route publication — fail closed).
- `networkVaultDbName(scope): Promise<string>` helper (`trailmesh_net_vault_v1::<32 hex>`).

## `src/domain/vaultCrypto.ts` — compatible additions
- New configs use 600 000 PBKDF2 iterations (stored per config, old 210 000 configs still unlock);
  iteration bounds checked; `encryptJson/decryptJson(key, value, aad)` with AES-GCM additional data.

## Tests: `tests/unit/privacy/*.test.ts` (vitest + fake-indexeddb/auto). Docs: `docs/SECURITY_MODEL.md`.

## Notes for Agent 5 (integration)
- `getTelemetry(hash)` RETURNS `null` (nothing stored) or `{ data?, locked }`; it does NOT throw when
  locked. `src/holochain/vaultPort.ts` currently wraps the whole object as `data` (type error) — use
  `const r = await vault.getTelemetry(h); return { data: r?.data ?? null, locked: r?.locked ?? false }`.
- `VaultScope.agentPubKey` accepts `AgentPubKeyB64 | string`. `lock()` and `close()` are synchronous.
- `listPrivacyZones()` throws `VaultLockedError` whenever encryption is enabled and locked (even with
  zero zones). On that error, do NOT publish a route: block publication with `VAULT_LOCKED`.
- Always build summaries with `buildPublicationPayload(entry, { rawTrack, zones })` (also for private
  and for every update), then `assertSafeOutgoingPayload(fnName, payload)` on the final wire payload.
