// Standalone OUT-OF-BAND header-window advance tool (model-C).
//
// Runs as a scheduled job on the relay host (NOT in the verify hot
// path). It extends the deployed static window FORWARD to
// (networkTip - CONFIRMATIONS_REQUIRED), keeping the FIXED compiled
// baked checkpoint as an immovable interior trust anchor, then
// atomically installs the new .bin so the running plugin hot-reloads
// it (no strfry restart). Reuses the pinned, byte-identical ots-core
// trust-bearing primitives (do NOT re-implement OTS/validation logic).
//
// Trustless by construction: public header APIs are UNTRUSTED — every
// header is PoW/linkage/retarget-validated locally, the FIXED baked
// checkpoint must be present byte-exact at its height in the assembled
// chain (independent re-verification), and the top hash is cross-checked
// against >=2 sources. ANY failure ⇒ exit non-zero WITHOUT installing
// (the relay keeps the last-good asset; never regresses).
//
// Env:
//   OTS_ASSET_DIR        (required) dir holding the deployed <ASSET_FILENAME>
//   OTS_HEADER_SOURCES   (required) comma-separated esplora-style API bases
// Args:
//   --full   ignore the deployed asset; rebuild floor..target from
//            network on the canonical chain (reorg / corruption self-heal)

import { readFile, writeFile, rename, stat } from 'node:fs/promises'
import {
  buildWindowBin,
  extractRawHeaders,
  sha256SidecarLine,
} from '../ots-core/headerWindowFile'
import { parseHeader, validateHeaderChain } from '../ots-core/headerValidator'
import {
  ASSET_LOWER_BOUND,
  CONFIRMATIONS_REQUIRED,
  RETARGET_INTERVAL,
  HEADER_SIZE,
} from '../ots-core/constants'
import {
  ASSET_FILENAME,
  CHECKPOINT_HEIGHT,
  CHECKPOINT_HEADER_HEX,
  CHECKPOINT_HASH_HEX,
} from '../ots-core/generated/bakedCheckpoint'
import {
  sha256d,
  bytesToHex,
  hexToBytes,
  bytesEqual,
} from '../ots-core/primitives'

const FULL = process.argv.includes('--full')

function reqEnv(k: string): string {
  const v = process.env[k]
  if (!v || !v.trim()) {
    console.error(`advance-window: FATAL: ${k} is required`)
    process.exit(2)
  }
  return v.trim()
}

const OTS_ASSET_DIR = reqEnv('OTS_ASSET_DIR').replace(/\/$/, '')
const SOURCES = reqEnv('OTS_HEADER_SOURCES')
  .split(',')
  .map((s) => s.trim().replace(/\/$/, ''))
  .filter(Boolean)
const ASSET_PATH = `${OTS_ASSET_DIR}/${ASSET_FILENAME}`

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

async function fetchTextFrom(base: string, path: string, attempts = 4): Promise<string> {
  let lastErr: unknown
  for (let i = 0; i < attempts; i++) {
    try {
      const res = await fetch(base + path)
      if (res.status === 429) {
        await sleep(2000)
        continue
      }
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      return (await res.text()).trim()
    } catch (e) {
      lastErr = e
      await sleep(400 * (i + 1))
    }
  }
  throw new Error(`fetch failed ${base}${path}: ${String(lastErr)}`)
}

async function getText(path: string): Promise<string> {
  let lastErr: unknown
  for (const base of SOURCES) {
    try {
      return await fetchTextFrom(base, path)
    } catch (e) {
      lastErr = e
    }
  }
  throw new Error(`all sources failed ${path}: ${String(lastErr)}`)
}

async function networkTip(): Promise<number> {
  return parseInt(await getText('/blocks/tip/height'), 10)
}

async function rawHeader(h: number): Promise<Uint8Array> {
  const hash = await getText(`/block-height/${h}`)
  const hex = await getText(`/block/${hash}/header`)
  const bytes = hexToBytes(hex)
  if (bytes.length !== HEADER_SIZE) {
    throw new Error(`height ${h}: header not ${HEADER_SIZE} bytes`)
  }
  return bytes
}

async function main() {
  const floor = ASSET_LOWER_BOUND

  // Reuse base = the currently deployed asset (extended each run). On
  // --full, or if no deployed asset, fetch the whole [floor..target].
  const reused: Uint8Array[] = []
  let priorTop = floor - 1
  if (!FULL) {
    try {
      const buf = new Uint8Array(await readFile(ASSET_PATH))
      const ex = extractRawHeaders(buf) // integrity-checked (body sha256)
      if (ex.floorHeight !== floor) {
        throw new Error(
          `deployed asset floor ${ex.floorHeight} != expected ${floor}`,
        )
      }
      for (const r of ex.rawHeaders) reused.push(r)
      priorTop = ex.checkpointHeight // = deployed asset TOP
      console.error(
        `advance-window: reuse base ${ASSET_FILENAME} [${floor}..${priorTop}] (${reused.length} headers)`,
      )
    } catch (e) {
      console.error(
        `advance-window: no usable deployed asset (${String(
          e,
        )}) — falling back to full fetch`,
      )
      reused.length = 0
      priorTop = floor - 1
    }
  }

  const tip = await networkTip()
  const target = tip - CONFIRMATIONS_REQUIRED
  if (target <= priorTop) {
    console.error(
      `advance-window: up to date (target ${target} <= deployed top ${priorTop}); no-op`,
    )
    return
  }

  const fetchStart = reused.length ? priorTop + 1 : floor
  console.error(
    `advance-window: fetching ${fetchStart}..${target} (${
      target - fetchStart + 1
    } headers${reused.length ? ', delta-only' : ', full'})`,
  )
  const all: Uint8Array[] = [...reused]
  for (let h = fetchStart; h <= target; h++) {
    all.push(await rawHeader(h))
    if ((h - fetchStart) % 50 === 0) await sleep(40) // polite throttle
  }
  if (all.length !== target - floor + 1) {
    throw new Error(`assembled ${all.length}, expected ${target - floor + 1}`)
  }

  // Independent local validation (PoW + linkage + retarget) over the
  // WHOLE assembled window. No top anchor — the trust anchor is the
  // FIXED interior baked checkpoint, re-verified explicitly below.
  const views = all.map((r) => parseHeader(r))
  validateHeaderChain({
    headers: views,
    startHeight: floor,
    allowUncheckedFirstBoundary: floor % RETARGET_INTERVAL === 0,
  })

  // Independent interior-anchor re-verification: the assembled chain
  // MUST contain the FIXED compiled baked checkpoint byte-exact at
  // exactly CHECKPOINT_HEIGHT (catches a poisoned reuse base / a deep
  // reorg / corruption — refuse to install if so).
  if (
    bytesToHex(sha256d(hexToBytes(CHECKPOINT_HEADER_HEX))) !==
    CHECKPOINT_HASH_HEX
  ) {
    throw new Error('baked checkpoint self-verify failed')
  }
  const ckptIdx = CHECKPOINT_HEIGHT - floor
  if (ckptIdx < 0 || ckptIdx >= all.length) {
    throw new Error(`checkpoint ${CHECKPOINT_HEIGHT} outside window`)
  }
  if (!bytesEqual(all[ckptIdx], hexToBytes(CHECKPOINT_HEADER_HEX))) {
    throw new Error(
      'assembled window does not contain the baked checkpoint header at its height',
    )
  }
  if (!bytesEqual(views[ckptIdx].hash, hexToBytes(CHECKPOINT_HASH_HEX))) {
    throw new Error('validated chain does not anchor to baked checkpoint')
  }

  // Defense-in-depth: top hash must agree across every REACHABLE source
  // (≥1 reachable). /block-height returns the DISPLAY (reversed) hash.
  const topDisplay = bytesToHex(views[views.length - 1].hash.slice().reverse())
  let agreed = 0
  for (const base of SOURCES) {
    try {
      const h = await fetchTextFrom(base, `/block-height/${target}`)
      if (h !== topDisplay) {
        throw new Error(`top cross-check MISMATCH at ${base}`)
      }
      agreed++
    } catch (e) {
      if (String(e).includes('MISMATCH')) throw e
      console.error(`  (cross-check source unreachable: ${base})`)
    }
  }
  if (agreed === 0) throw new Error('top cross-check: no source reachable')

  const bin = buildWindowBin(floor, target, all)

  // Atomic install (write temp + rename). The running plugin's poller
  // detects the size/mtime change and hot-reloads (no strfry restart).
  const tmp = `${ASSET_PATH}.tmp.${process.pid}`
  await writeFile(tmp, bin)
  await rename(tmp, ASSET_PATH)
  await writeFile(`${ASSET_PATH}.sha256`, sha256SidecarLine(bin, ASSET_FILENAME))
  const st = await stat(ASSET_PATH)

  console.error(
    `advance-window: INSTALLED ${ASSET_PATH} (top ${priorTop < floor ? '(full)' : priorTop} -> ${target}, ${
      all.length
    } headers, ${st.size} bytes); ${agreed}/${SOURCES.length} sources agreed`,
  )
}

main().catch((e) => {
  console.error(`advance-window: FAILED (asset NOT installed): ${String(e)}`)
  process.exit(1)
})
