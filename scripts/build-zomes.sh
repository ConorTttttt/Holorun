#!/usr/bin/env bash
# Build every TrailMesh zome to WebAssembly, reproducibly and without leaking local paths.
#
#   npm run holochain:build          (= bash scripts/build-zomes.sh [extra cargo args])
#
# Output: target/wasm32-unknown-unknown/release/{trailmesh_integrity,activities,profiles,social,clubs,sharing_integrity,sharing}.wasm
#
# Why the flags matter (DNA-hash tripwire):
# - Panic location strings embed absolute source paths. Without --remap-path-prefix the
#   integrity WASM -- and therefore the DNA hash -- would depend on the builder's home
#   directory and checkout location (splitting the network between developers) and would
#   leak the username into every published DNA. CARGO_HOME is remapped to /cargo and the
#   checkout (the repository root) to /src.
# - getrandom 0.3 needs an explicit backend on wasm32-unknown-unknown; the HDK provides the
#   "custom" backend.
# - CARGO_ENCODED_RUSTFLAGS (0x1f-separated) is used instead of RUSTFLAGS because RUSTFLAGS
#   is split on spaces and checkout paths may contain spaces. It also takes precedence over
#   the rustflags in .cargo/config.toml, so both must carry the same getrandom cfg.
# Changing any of these flags changes the DNA hash: call it out in commits and reports.
#
# Only the zome packages are built (never tests/sweettest, which compiles a whole conductor).
# Parallelism: CARGO_BUILD_JOBS (default 2, several agents/developers may share the machine).
set -euo pipefail
cd "$(dirname "$0")/.."

ZOME_PACKAGES=(trailmesh_integrity activities profiles social clubs sharing_integrity sharing)

cargo_home="${CARGO_HOME:-$HOME/.cargo}"
cargo_home="$(cd "$cargo_home" 2>/dev/null && pwd -P || printf '%s' "$cargo_home")"
checkout="$(pwd -P)"
sep=$'\x1f'
flags=(
  "--cfg" 'getrandom_backend="custom"'
  "--remap-path-prefix=${cargo_home}=/cargo"
  "--remap-path-prefix=${checkout}=/src"
)
CARGO_ENCODED_RUSTFLAGS="$(IFS="$sep"; printf '%s' "${flags[*]}")"
export CARGO_ENCODED_RUSTFLAGS
unset RUSTFLAGS
export CARGO_BUILD_JOBS="${CARGO_BUILD_JOBS:-2}"

pkg_args=()
for p in "${ZOME_PACKAGES[@]}"; do pkg_args+=(-p "$p"); done

echo "build-zomes: cargo build --release --locked --target wasm32-unknown-unknown ${pkg_args[*]} (jobs=${CARGO_BUILD_JOBS})"
cargo build --release --locked --target wasm32-unknown-unknown "${pkg_args[@]}" "$@"

out_dir="target/wasm32-unknown-unknown/release"
missing=0
for p in "${ZOME_PACKAGES[@]}"; do
  f="${out_dir}/${p}.wasm"
  if [[ -f "$f" ]]; then
    printf 'build-zomes: %-24s %8d bytes  sha256 %s\n' "${p}.wasm" "$(stat -c %s "$f")" "$(sha256sum "$f" | cut -c1-16)"
  else
    echo "build-zomes: MISSING ${f}" >&2
    missing=1
  fi
done
exit "$missing"
