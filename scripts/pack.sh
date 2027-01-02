#!/usr/bin/env bash
# Pack the built zome WASM into workdir/{trailmesh,sharing}.dna and workdir/trailmesh.happ and print
# the DNA hash (as bundled, i.e. without the per-network seed the launcher sets at install).
#
#   npm run holochain:pack      (run npm run holochain:build first)
#
# The hc binary is resolved like scripts/lib/tools.ts: $HOLOCHAIN_BIN_DIR, ~/.hc-tools/bin,
# then PATH, and must be holochain_cli 0.7.2.
set -euo pipefail
cd "$(dirname "$0")/.."

EXPECTED_HC="holochain_cli 0.7.2"
hc_bin=""
for cand in "${HOLOCHAIN_BIN_DIR:+${HOLOCHAIN_BIN_DIR}/hc}" "${HOME}/.hc-tools/bin/hc"; do
  if [[ -n "$cand" && -x "$cand" ]]; then hc_bin="$cand"; break; fi
done
if [[ -z "$hc_bin" ]]; then hc_bin="$(command -v hc || true)"; fi
if [[ -z "$hc_bin" ]]; then
  echo "pack: hc not found (looked in \$HOLOCHAIN_BIN_DIR, ~/.hc-tools/bin, PATH); run npm run holochain:setup" >&2
  exit 1
fi
hc_version="$("$hc_bin" --version 2>/dev/null || true)"
if [[ "$hc_version" != "$EXPECTED_HC" ]]; then
  echo "pack: ${hc_bin} reports '${hc_version}', expected '${EXPECTED_HC}'" >&2
  exit 1
fi

for z in trailmesh_integrity activities profiles social clubs sharing_integrity sharing; do
  if [[ ! -f "target/wasm32-unknown-unknown/release/${z}.wasm" ]]; then
    echo "pack: missing target/wasm32-unknown-unknown/release/${z}.wasm; run npm run holochain:build" >&2
    exit 1
  fi
done

# The sharing coordinator has a test-only `probe` feature with raw calls. Never ship it.
if grep -aq "probe_try_all_keys" target/wasm32-unknown-unknown/release/sharing.wasm; then
  echo "pack: sharing.wasm was built with the test-only probe feature; run npm run holochain:build" >&2
  exit 1
fi

mkdir -p workdir
"$hc_bin" dna pack dnas/trailmesh -o workdir/trailmesh.dna
"$hc_bin" dna pack dnas/sharing -o workdir/sharing.dna
"$hc_bin" app pack happ -o workdir/trailmesh.happ
sharing_hash="$("$hc_bin" dna hash workdir/sharing.dna)"
dna_hash="$("$hc_bin" dna hash workdir/trailmesh.dna)"
echo "pack: workdir/trailmesh.dna   $(stat -c %s workdir/trailmesh.dna) bytes"
echo "pack: workdir/trailmesh.happ  $(stat -c %s workdir/trailmesh.happ) bytes"
echo "pack: DNA hash (bundle, no network seed): ${dna_hash}"
echo "pack: sharing DNA hash (bundle, no network seed): ${sharing_hash}"
