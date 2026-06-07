#!/usr/bin/env bash
# Scheduled OUT-OF-BAND header-window advance (model-C). Extends the
# deployed static window forward to (tip - CONFIRMATIONS_REQUIRED) and
# atomically installs it; the running plugin hot-reloads it (no strfry
# restart). Incremental by default; on failure (bad reuse base / reorg
# / corruption the tool refuses to install) it self-heals with --full
# (rebuild floor..target from the canonical chain). Never installs a
# window that fails validation/anchor/cross-check ⇒ never regresses.
set -u
NODE="${NODE:-/usr/bin/node}"
TOOL="${OTS_ADVANCE_MJS:-/opt/ots-enabled-strfry/plugins/advance-window.mjs}"

if "$NODE" "$TOOL"; then
  exit 0
fi
echo "ots-advance: incremental failed; retrying --full (self-heal)" >&2
exec "$NODE" "$TOOL" --full
