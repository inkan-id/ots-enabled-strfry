#!/usr/bin/env bash
# Scheduled BOUNDED recent-window reindex. Re-feeds the last
# OTS_REINDEX_WINDOW_SECONDS (default 48h) of kind-31045 from strfry's
# own DB back through the plugin so that any 31045 ingested BEFORE its
# Bitcoin anchor was relay-verifiable (anchor within the last 6 / asset
# not yet advanced) — and then deduped by strfry forever — gets its
# side-index entry once the asset/confirmations have caught up.
#
# Bounded (recent window only, a few strfry scans), idempotent +
# monotone-best (re-runs are safe; already-indexed entries unchanged),
# offline (uses the current hot asset the advance job keeps fresh),
# NO L0 whitelist (reindex of already-trusted stored events).
set -u
NODE="${NODE:-/usr/bin/node}"
STRFRY="${STRFRY_BIN:-/opt/ots-enabled-strfry/bin/strfry}"
CONF="${STRFRY_CONF:-/opt/ots-enabled-strfry/config/strfry.conf}"
PLUGIN="${OTS_PLUGIN_MJS:-/opt/ots-enabled-strfry/plugins/ots-write-policy.mjs}"
ASSET_DIR="${OTS_ASSET_DIR:-/opt/ots-enabled-strfry/ots/asset}"
INDEX_DIR="${OTS_INDEX_DIR:-/opt/ots-enabled-strfry/ots/index}"
WINDOW_SECONDS="${OTS_REINDEX_WINDOW_SECONDS:-172800}"   # 48h
SINCE=$(( $(date -u +%s) - WINDOW_SECONDS ))

"$STRFRY" --config "$CONF" scan "{\"kinds\":[31045],\"since\":$SINCE}" 2>/dev/null \
 | "$NODE" -e 'const rl=require("readline").createInterface({input:process.stdin});rl.on("line",l=>{l=l.trim();if(l)process.stdout.write(JSON.stringify({type:"new",event:JSON.parse(l)})+"\n")})' \
 | OTS_ASSET_DIR="$ASSET_DIR" OTS_INDEX_DIR="$INDEX_DIR" "$NODE" "$PLUGIN" >/dev/null

echo "ots-reindex-recent: done (since=$SINCE window=${WINDOW_SECONDS}s)" >&2
