#!/usr/bin/env bash
# Source-first release smoke test. Requires strfry system build deps.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

echo "==> build plugin"
(cd "$ROOT/plugin" && npm install && npm run build && npm test)

echo "==> build patched strfry"
(cd "$ROOT/build" && ./build.sh)

BIN="$ROOT/build/workspace/strfry/strfry"
OTS_COMPOSE="$ROOT/build/workspace/strfry/src/OtsCompose.h"

echo "==> check version suffix"
"$BIN" --version | grep -F '+ots'

echo "==> check pending-storemiss no-splice guard"
test "$(grep -c 'state == 2' "$OTS_COMPOSE")" = "1"

echo "release smoke OK"
