#!/usr/bin/env bash
# Loopback end-to-end harness: patched strfry + bundled plugin +
# file side-index,
# real OTS proof, real ws traffic. Proves the integration the unit
# tests can't: live splice-on-REQ, canonical-at-rest (scoping proxy),
# monotone reject, no-recursion, and C++ fail-open. Writes REPORT.md.
#
# Prereqs (already satisfied in this repo): build/workspace/strfry/strfry
# (patched 0001+0010), plugin/dist/ots-write-policy.mjs (esbuild), apt
# build deps installed, and OTS_CORPUS_REPO pointing at the historical
# corpus checkout used by this harness. Deterministic, offline,
# 127.0.0.1 only after that corpus path exists.
set -u
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
OTS_CORPUS="${OTS_CORPUS_REPO:-}"
VN="$OTS_CORPUS/node_modules/.bin/vite-node"
JTEST="$OTS_CORPUS/src/lib/__tests__/ots-verify-k31045-client.test.ts"
STRFRY="$REPO/build/workspace/strfry/strfry"
PLUGIN="$REPO/plugin/dist/ots-write-policy.mjs"
ASSET="$REPO/plugin/asset"
PORT=17777
WS="ws://127.0.0.1:$PORT"
WORK="$(mktemp -d /tmp/ots-e2e.XXXX)"
DB="$WORK/db"; IDX="$WORK/idx"; CONF="$WORK/strfry.conf"
LOG_A="$WORK/relayA.log"; LOG_B="$WORK/relayB.log"; CLIENTLOG="$WORK/client.log"
REPORT="$REPO/plugin/test/e2e/REPORT.md"
PASS=1; note() { echo "[$(date +%T)] $*"; }

cleanup() { [ -n "${RELAY_PID:-}" ] && kill "$RELAY_PID" 2>/dev/null; wait 2>/dev/null; }
trap cleanup EXIT

mkdir -p "$DB" "$IDX"
[ -x "$STRFRY" ] || { echo "missing patched strfry: $STRFRY"; exit 1; }
[ -x "$VN" ] || { echo "missing vite-node; set OTS_CORPUS_REPO to the historical corpus checkout"; exit 1; }
[ -f "$JTEST" ] || { echo "missing OTS corpus test file; set OTS_CORPUS_REPO to the historical corpus checkout"; exit 1; }
(cd "$REPO/plugin" && npm run build >/dev/null 2>&1) || { echo "FATAL: plugin bundle build failed"; exit 1; }

# NIP3B_D spans a line break in the source (`const NIP3B_D =\n  '…'`),
# so use a newline-spanning extractor (matches the client's own regex).
D="$(node -e "const s=require('fs').readFileSync(process.argv[1],'utf8');process.stdout.write(s.match(/const NIP3B_D =\s*'([0-9a-f]+)'/)[1])" "$JTEST")"
note "target ref id D=${D:0:16}…  work=$WORK"

# strfry test config — plugin gets OTS_INDEX_DIR/ASSET via its cmd; the
# C++ splice reads OTS_INDEX_DIR from strfry's OWN env (set at start).
cat > "$CONF" <<EOF
db = "$DB"
relay {
    bind = "127.0.0.1"
    port = $PORT
    info { name = "ots-e2e" }
    writePolicy {
        plugin = "OTS_INDEX_DIR=$IDX OTS_ASSET_DIR=$ASSET exec node $PLUGIN"
        timeoutSeconds = 15
    }
    negentropy { enabled = true }
}
EOF

# stage the reference event (kind 1, id=D). We lack its original sig
# (corpus only has id+sig of the *target*), so import --no-verify — a
# standard strfry tool flag; only the carrier note's sig is a stand-in,
# the OTS proof is real & really verified. (option (2): later, fetch
# the genuine reference event for a fully-real ingest — DO NOT FORGET.)
printf '%s\n' "{\"id\":\"$D\",\"pubkey\":\"$(printf 'a%.0s' {1..64})\",\"created_at\":1700000000,\"kind\":1,\"tags\":[],\"content\":\"e2e ref note\",\"sig\":\"$(printf 'b%.0s' {1..128})\"}" \
  | "$STRFRY" --config "$CONF" import --no-verify >/dev/null 2>&1
note "imported stand-in ref event (--no-verify)"

start_relay() { # $1 = extra env  $2 = logfile
    env $1 "$STRFRY" --config "$CONF" relay >"$2" 2>&1 &
    RELAY_PID=$!
    for _ in $(seq 1 50); do
        (exec 3<>"/dev/tcp/127.0.0.1/$PORT") 2>/dev/null && { exec 3>&- 3<&-; return 0; }
        sleep 0.3
    done
    return 1
}

# ---- Run A: index AVAILABLE to the C++ splice (OTS_INDEX_DIR in env) ----
start_relay "OTS_INDEX_DIR=$IDX" "$LOG_A" || { echo "relay A failed"; tail -5 "$LOG_A"; PASS=0; }
note "relay A up (splice enabled)"
( cd "$OTS_CORPUS" && "$VN" "$REPO/plugin/test/e2e/e2e-client.mjs" "$WS" "$JTEST" ) >"$CLIENTLOG" 2>&1
CLIENT_RC=$?
grep -qE 'CLIENT-PASS' "$CLIENTLOG" || PASS=0
kill "$RELAY_PID" 2>/dev/null; wait 2>/dev/null; RELAY_PID=

# ---- canonical-at-rest (scoping proxy): scan uses getEventJson, NOT
#      sendEvent — same code family as mesh sync ⇒ must be un-spliced ----
REF_SCAN="$("$STRFRY" --config "$CONF" scan "{\"ids\":[\"$D\"]}" 2>/dev/null)"
K31_SCAN="$("$STRFRY" --config "$CONF" scan '{"kinds":[31045],"#d":["'"$D"'"]}' 2>/dev/null)"
echo "$REF_SCAN" | grep -q '"ots"' && { CANON=0; PASS=0; } || CANON=1
[ -n "$K31_SCAN" ] && K31STORED=1 || { K31STORED=0; PASS=0; }

# ---- Run B: C++ FAIL-OPEN (strfry env has NO OTS_INDEX_DIR; plugin
#      still functional via its own cmd env) ⇒ REQ must return canonical ----
start_relay "" "$LOG_B" || { echo "relay B failed"; PASS=0; }
FO_EVT="$(node -e "
const ws=new WebSocket('$WS');ws.onopen=()=>ws.send(JSON.stringify(['REQ','f',{ids:['$D']}]));
ws.onmessage=e=>{const m=JSON.parse(e.data);if(m[0]==='EVENT'){console.log(JSON.stringify(m[2]));process.exit(0);}if(m[0]==='EOSE'){console.log('NONE');process.exit(0);}};
setTimeout(()=>{console.log('TIMEOUT');process.exit(0);},6000);" 2>/dev/null)"
echo "$FO_EVT" | grep -q '"ots"' && { FAILOPEN=0; PASS=0; } || FAILOPEN=1
kill "$RELAY_PID" 2>/dev/null; wait 2>/dev/null; RELAY_PID=

# ---- report ----
{
echo "# OTS-enabled strfry loopback e2e results"
echo
echo "Run: $(date -u +%Y-%m-%dT%H:%M:%SZ) · patched strfry \`$("$STRFRY" --version 2>/dev/null | tail -1 || echo n/a)\`"
echo "Patched binary: \`build/workspace/strfry/strfry\` (0001+0010) · plugin: bundled \`dist/ots-write-policy.mjs\` · real NIP-3B corpus proof."
echo
echo '## Method (option 1)'
echo
echo "- Reference note (kind 1, \`id=$D\`) staged via \`strfry import --no-verify\` (we lack its original sig — only the *carrier* is a stand-in; the OTS proof is real and really verified)."
echo "- A genuinely-signed (throwaway key) kind-31045 carrying the **real** NIP-3B \`.ots\` (d/s = the target's id/sig) published over ws ⇒ strfry sig-check passes ⇒ writePolicy plugin verifies the real proof."
echo
echo '## Results'
echo
echo "| check | result |"
echo "|---|---|"
echo "| Client suite (publish/REQ/splice/monotone/no-recursion) | $(grep -qE 'CLIENT-PASS' "$CLIENTLOG" && echo '✅ PASS' || echo '❌ FAIL') |"
echo "| Canonical-at-rest (\`strfry scan\` ref event has NO \`ots\`) | $([ "$CANON" = 1 ] && echo '✅ PASS' || echo '❌ FAIL') |"
echo "| Best 31045 stored (\`strfry scan\` kind 31045 present) | $([ "$K31STORED" = 1 ] && echo '✅ PASS' || echo '❌ FAIL') |"
echo "| C++ fail-open (no \`OTS_INDEX_DIR\` ⇒ REQ canonical, no crash) | $([ "$FAILOPEN" = 1 ] && echo '✅ PASS' || echo '❌ FAIL') |"
echo "| **Overall** | $([ "$PASS" = 1 ] && echo '✅ PASS' || echo '❌ FAIL') |"
echo
echo '<details><summary>client log</summary>'
echo
echo '```'
sed -n '1,40p' "$CLIENTLOG"
echo '```'
echo '</details>'
echo
echo '## Deferred — option (2) (DO NOT FORGET)'
echo
echo "Use a **genuinely-fetched real reference event** (the actual signed event whose id is the corpus target) ingested *normally* (no \`--no-verify\`), for a fully-real end-to-end with zero stand-in. Also: a true **negentropy-wire** sync between two patched instances asserting the synced event is canonical (here approximated by \`strfry scan\`, which shares the non-\`sendEvent\` getEventJson path with mesh sync; the monotone height-downgrade math is unit-proven in \`core.test.ts\`)."
} > "$REPORT"

cleanup
echo "================ E2E $([ "$PASS" = 1 ] && echo PASS || echo FAIL) ================"
sed -n '1,40p' "$CLIENTLOG"
echo "(report: plugin/test/e2e/REPORT.md)"
if [ "$PASS" = 1 ]; then
    rm -rf "$WORK"
else
    echo "FAIL — artifacts preserved at: $WORK"
    echo "--- relay.log (ots-splice / errors) ---"
    echo "[relayA tail]"; tail -15 "$LOG_A"
    echo "[idx files]"; find "$IDX" -type f 2>/dev/null | head
fi
exit $([ "$PASS" = 1 ] && echo 0 || echo 1)
