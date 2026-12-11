# Agent 6 (QA) plan

Scope: `tests/`, `scripts/test-*`, `vitest.config.ts`, `.github/workflows/trailmesh.yml`
(repo-root `.github/workflows/` exists, so the workflow goes there with
`working-directory: trailmesh`), `docs/TEST_REPORT.md`. No edits to other agents' files.

1. Sweettest crate (`tests/sweettest`): compiled early in a separate target dir
   (`target/sweettest`, `CARGO_PROFILE_DEV_OPT_LEVEL=1`, `DEBUG=0`, 3 jobs) so it never
   holds the lock other agents' `cargo check` runs need.
   - Shared helpers in `src/lib.rs`: load `workdir/trailmesh.dna`, 3-conductor batch
     (`SweetConductorBatch::standard(3)` = in-process loopback kitsune2 bootstrap/relay,
     verified in holochain-0.7.2 `sweet_rendezvous.rs`), bounded polling helper.
   - Raw-write probe: a test-only coordinator zome `tm_qa_probe` (own cargo workspace under
     `tests/sweettest/probe_zome/`) added to the DnaFile. Coordinators are not part of the
     DNA hash, so the test asserts the probe DNA hash == the real DNA hash and then lets Bob
     craft raw `update_entry`/`delete_entry`/`create_link` against Alice's data so that
     integrity validation (not the coordinator) is what rejects it.
   - Scenarios S1-S9, S13 + negative validation cases.
2. Vitest (`vitest.config.ts`, node env): unit tests for `src/holochain/{mappers,errors,
   contract}.ts`, Rust/TS `UI_CALLABLE_FUNCTIONS` contract, `LocalFitnessRepository` with
   fake-indexeddb, `HolochainFitnessRepository` with a recording fake client (payload
   privacy, S11), includes Agent 4's `tests/unit/privacy/`.
3. Real-process multi-agent (`tests/multi-agent/*.test.ts`, separate vitest config) via
   Agent 1's `scripts/lib/network.ts`: S1-S3, S5-S8, S12 (stop/restart Bob), privacy
   inspection of Bob/Charlie data dirs (marker string + true coordinates absent; route
   avoids zone).
4. Browser e2e (`tests/e2e/`, Playwright library) against `npm run holochain:dev`; S14/S15.
5. `scripts/test-holochain.sh`, CI workflow (not executable here), `docs/TEST_REPORT.md`
   with category/command/observed result per test. Unexecuted tests are never "passed".
Processes: everything I start is tracked by PID and stopped; nothing else is touched.
