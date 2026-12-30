#!/usr/bin/env bash
# TrailMesh Holochain test runner (QA, Agent 6) — `npm run holochain:test`.
#
#   1. build zomes + pack DNA/hApp           (scripts/build-zomes.sh, scripts/pack.sh)
#   2. build the test-only probe coordinator  (tests/sweettest/probe_zome -> target/qa-probe)
#      and the private-sharing prototype     (dnas/sharing -> target/qa-sharing)
#   3. Sweettest (in-process SweetConductors) (cargo test -p trailmesh_sweettest)
#   4. real-process multi-agent tests         (3 holochain processes + loopback bootstrap/relay)
#   5. optional browser e2e                   (TM_TEST_E2E=1; needs a Playwright library + Chrome)
#
# Exits non-zero if any stage fails (later stages still run so one report shows everything;
# set TM_TEST_FAIL_FAST=1 to stop at the first failure).
#
# Env: HOLOCHAIN_BIN_DIR (default ~/.hc-tools/bin), CARGO_BUILD_JOBS (default 3),
#      TM_SKIP_BUILD=1 (reuse workdir/ bundle + probe wasm), TM_SWEETTEST_FILTER (cargo test --test <name>).
# Never uses public bootstrap/relay servers; every process started here is stopped by its runner.
set -uo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

export CARGO_BUILD_JOBS="${CARGO_BUILD_JOBS:-3}"
if [[ -z "${HOLOCHAIN_BIN_DIR:-}" && -d "$HOME/.hc-tools/bin" ]]; then
  export HOLOCHAIN_BIN_DIR="$HOME/.hc-tools/bin"
fi

declare -a RESULTS=()
FAILED=0
stage() {
  local name="$1"; shift
  local t0=$SECONDS
  echo "==> [test-holochain] $name"
  if "$@"; then
    RESULTS+=("PASS  $name ($((SECONDS - t0)) s)")
  else
    RESULTS+=("FAIL  $name ($((SECONDS - t0)) s)")
    FAILED=1
    if [[ "${TM_TEST_FAIL_FAST:-0}" == "1" ]]; then summary; exit 1; fi
  fi
}
summary() {
  echo
  echo "==> [test-holochain] summary"
  printf '    %s\n' "${RESULTS[@]}"
}

build_probe() {
  ( cd tests/sweettest/probe_zome &&
    CARGO_TARGET_DIR="$ROOT/target/qa-probe" cargo build --release --target wasm32-unknown-unknown )
}

# Private-sharing prototype (dnas/sharing) with its test-only `probe` calls. Kept out of
# target/wasm32-unknown-unknown so a probe build is never packed by accident.
build_sharing() {
  CARGO_TARGET_DIR="$ROOT/target/qa-sharing" cargo build --release --locked \
    --target wasm32-unknown-unknown -p sharing_integrity -p sharing --features sharing/probe
}

run_sweettest() {
  local -a sel=()
  if [[ -n "${TM_SWEETTEST_FILTER:-}" ]]; then sel=(--test "$TM_SWEETTEST_FILTER"); fi
  # Separate target dir + light dev profile: the conductor is large; one test binary at a time.
  # --no-fail-fast: run every test binary even if an earlier one fails.
  CARGO_TARGET_DIR="$ROOT/target/sweettest" \
  CARGO_PROFILE_DEV_OPT_LEVEL=1 CARGO_PROFILE_DEV_DEBUG=0 \
  TM_DNA_PATH="$ROOT/workdir/trailmesh.dna" \
  TM_SHARING_WASM_DIR="$ROOT/target/qa-sharing/wasm32-unknown-unknown/release" \
  TM_QA_PROBE_WASM="$ROOT/target/qa-probe/wasm32-unknown-unknown/release/tm_qa_probe.wasm" \
    cargo test --no-fail-fast -p trailmesh_sweettest "${sel[@]}" -- --test-threads=1 --nocapture
}

run_multi_agent() {
  npx vitest run --config tests/multi-agent/vitest.config.ts
}

run_e2e() {
  npx tsx tests/e2e/network-ui.e2e.ts
}

if [[ "${TM_SKIP_BUILD:-0}" != "1" ]]; then
  stage "build zomes" bash scripts/build-zomes.sh
  stage "pack DNA + hApp" bash scripts/pack.sh
  stage "build QA probe coordinator" build_probe
  stage "build sharing prototype zomes" build_sharing
fi
stage "Sweettest (in-process conductors)" run_sweettest
stage "real-process multi-agent (3 holochain processes)" run_multi_agent
if [[ "${TM_TEST_E2E:-0}" == "1" ]]; then
  stage "browser e2e (Playwright library)" run_e2e
fi

summary
exit "$FAILED"
