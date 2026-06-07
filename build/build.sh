#!/usr/bin/env bash
# Reproducible OFFLINE build of the OTS-patched strfry.
#
#   copy ../vendor/strfry  ->  apply ../patches/*.patch  ->  make
#
# NO network, NO git, NO submodule fetch: the pinned upstream source
# (incl. all submodules) is vendored in ../vendor/strfry. `make
# setup-golpe` is intentionally NOT run — it only does
# `git submodule update`, and submodules are already vendored, so the
# Makefile's SETUP_CHECK_FILE (golpe/external/hoytech-cpp/README.md)
# is present and plain `make` builds.
#
# Produces: ./workspace/strfry/strfry  (the relay binary)
#
# Build deps (system libs/tools, NOT vendored — see build/README.md):
#   build-essential g++ make perl pkg-config libssl-dev zlib1g-dev
#   liblmdb-dev libsecp256k1-dev libzstd-dev libflatbuffers-dev
#   flatbuffers-compiler   (flatc — used by golpe rasgueadb-generate)

set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/.." && pwd)"
PIN="$(tr -d ' \t\r\n' < "$ROOT/STRFRY_PIN")"
VER="$(tr -d ' \t\r\n' < "$ROOT/STRFRY_VERSION")"
WORK="${1:-$HERE/workspace}"
SRC="$WORK/strfry"

[ -d "$ROOT/vendor/strfry" ] || { echo "FATAL: vendor/strfry missing (see vendor/PROVENANCE.md)"; exit 1; }

echo "==> pin     : $PIN"
echo "==> version : $VER"
echo "==> offline build from vendor/ (no network, no git)"

rm -rf "$SRC"
mkdir -p "$WORK"
cp -a "$ROOT/vendor/strfry" "$SRC"

shopt -s nullglob
patches=( "$ROOT"/patches/*.patch )
if [ ${#patches[@]} -gt 0 ]; then
  echo "==> applying ${#patches[@]} patch(es) in order"
  for p in "${patches[@]}"; do
    echo "    - $(basename "$p")"
    # loud failure = STOP (see ../UPGRADE.md): pin moved / patch stale
    patch -p1 -d "$SRC" --batch --forward < "$p"
  done
else
  echo "==> no patches (patches/ empty) — building pinned UPSTREAM as-is"
fi

# Pinned, meaningful version string. The 0001 patch makes golpe's
# pre-build.pl honour this env var (a .git-less vendored tree would
# otherwise report 'no-git-commits').
export APP_GIT_VERSION="$VER"

echo "==> make (NO setup-golpe; submodules are vendored)"
make -C "$SRC" -j"$(nproc)"

echo
echo "==> done: $SRC/strfry"
"$SRC/strfry" --version || true
