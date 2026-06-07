// src/lib/ots/headerStore.ts
//
// Pillar-2 HeaderStore (Phase 3). Browser-side, hub NOT in trust path.
// Ships the full-header window as a same-origin static asset; the
// client INDEPENDENTLY validates it against the single baked checkpoint
// (Option B), compacts to 36 B/block for OPFS/IndexedDB residence,
// retains a trailing full-header window for tail-sync retarget context,
// keeps the tip current via forward sync, and self-heals (any
// integrity/version failure → re-bootstrap).
//
// Substrate is abstracted (OtsKv): InMemory (Node/tests), OPFS
// (default in browser), IndexedDB (fallback). The pure pipeline
// (parse/integrity/compact/validate/tail) is environment-agnostic and
// unit-tested against the real .bin fixture. OPFS/IndexedDB adapters
// are thin and only exercised in a real browser.

import {
  sha256,
  sha256d,
  hexToBytes,
  bytesToHex,
  bytesEqual,
} from './primitives'
import {
  parseHeader,
  validateHeaderChain,
  HeaderView,
} from './headerValidator'
import {
  HEADER_SIZE,
  COMPACT_RECORD_SIZE,
  TRAILING_FULL_HEADERS,
  RETARGET_INTERVAL,
  CONFIRMATIONS_REQUIRED,
  requireHeaderSources,
  CONTENT_FLOOR,
} from './constants'
import * as baked from './generated/bakedCheckpoint'

/**
 * The single baked trust anchor. Production uses the generated
 * module; tests inject a fixture so regenerating the production
 * artifact never changes test expectations.
 */
export interface CheckpointConstants {
  ASSET_FILENAME: string
  ASSET_FLOOR_HEIGHT: number
  CHECKPOINT_HEIGHT: number
  CHECKPOINT_HEADER_HEX: string
  CHECKPOINT_HASH_HEX: string
  SNAPSHOT_VERSION: number
}

const DEFAULT_CHECKPOINT: CheckpointConstants = {
  ASSET_FILENAME: baked.ASSET_FILENAME,
  ASSET_FLOOR_HEIGHT: baked.ASSET_FLOOR_HEIGHT,
  CHECKPOINT_HEIGHT: baked.CHECKPOINT_HEIGHT,
  CHECKPOINT_HEADER_HEX: baked.CHECKPOINT_HEADER_HEX,
  CHECKPOINT_HASH_HEX: baked.CHECKPOINT_HASH_HEX,
  SNAPSHOT_VERSION: baked.SNAPSHOT_VERSION,
}

/* ---------------- substrate ---------------- */

export interface OtsKv {
  read(key: string): Promise<Uint8Array | null>
  write(key: string, data: Uint8Array): Promise<void>
  delete(key: string): Promise<void>
}

export class InMemoryKv implements OtsKv {
  private m = new Map<string, Uint8Array>()
  async read(k: string) {
    return this.m.get(k) ?? null
  }
  async write(k: string, d: Uint8Array) {
    this.m.set(k, d.slice())
  }
  async delete(k: string) {
    this.m.delete(k)
  }
}

/** OPFS-backed KV (browser default). Not runtime-tested in Node. */
export class OpfsKv implements OtsKv {
  private async dir() {
    return await (
      navigator as unknown as {
        storage: { getDirectory(): Promise<any> }
      }
    ).storage.getDirectory()
  }
  async read(k: string) {
    try {
      const d = await this.dir()
      const fh = await d.getFileHandle(k)
      const f = await fh.getFile()
      return new Uint8Array(await f.arrayBuffer())
    } catch {
      return null
    }
  }
  async write(k: string, data: Uint8Array) {
    const d = await this.dir()
    const fh = await d.getFileHandle(k, { create: true })
    const w = await fh.createWritable()
    await w.write(data)
    await w.close()
  }
  async delete(k: string) {
    try {
      const d = await this.dir()
      await d.removeEntry(k)
    } catch {
      /* ignore */
    }
  }
}

/** IndexedDB-backed KV (browser fallback). Not runtime-tested in Node. */
export class IndexedDbKv implements OtsKv {
  private DB = 'ots-headers'
  private STORE = 'blobs'
  private open(): Promise<IDBDatabase> {
    return new Promise((res, rej) => {
      const r = indexedDB.open(this.DB, 1)
      r.onupgradeneeded = () => r.result.createObjectStore(this.STORE)
      r.onsuccess = () => res(r.result)
      r.onerror = () => rej(r.error)
    })
  }
  async read(k: string) {
    const db = await this.open()
    return new Promise<Uint8Array | null>((res, rej) => {
      const tx = db.transaction(this.STORE, 'readonly')
      const rq = tx.objectStore(this.STORE).get(k)
      rq.onsuccess = () =>
        res(rq.result ? new Uint8Array(rq.result as ArrayBuffer) : null)
      rq.onerror = () => rej(rq.error)
    })
  }
  async write(k: string, data: Uint8Array) {
    const db = await this.open()
    return new Promise<void>((res, rej) => {
      const tx = db.transaction(this.STORE, 'readwrite')
      tx.objectStore(this.STORE).put(
        data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength),
        k,
      )
      tx.oncomplete = () => res()
      tx.onerror = () => rej(tx.error)
    })
  }
  async delete(k: string) {
    const db = await this.open()
    return new Promise<void>((res, rej) => {
      const tx = db.transaction(this.STORE, 'readwrite')
      tx.objectStore(this.STORE).delete(k)
      tx.oncomplete = () => res()
      tx.onerror = () => rej(tx.error)
    })
  }
}

/** Feature-detect: OPFS default, IndexedDB fallback. */
export function pickKv(): OtsKv {
  try {
    const nav = navigator as unknown as {
      storage?: { getDirectory?: unknown }
    }
    if (typeof navigator !== 'undefined' && nav.storage?.getDirectory) {
      return new OpfsKv()
    }
  } catch {
    /* fall through */
  }
  if (typeof indexedDB !== 'undefined') return new IndexedDbKv()
  return new InMemoryKv()
}

/* ---------------- asset parsing ---------------- */

const K_COMPACT = 'compact.bin'
const K_TRAILING = 'trailing.bin'
const K_META = 'meta.json'

export interface AssetParse {
  floorHeight: number
  checkpointHeight: number
  recordCount: number
  snapshotVersion: number
  body: Uint8Array // recordCount * 80
}

export function parseAsset(buf: Uint8Array): AssetParse {
  if (buf.length < 64) throw new Error('asset: too short')
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength)
  if (new TextDecoder().decode(buf.slice(0, 6)) !== 'INKHDR') {
    throw new Error('asset: bad magic')
  }
  const floorHeight = dv.getUint32(8, true)
  const checkpointHeight = dv.getUint32(12, true)
  const recordCount = dv.getUint32(16, true)
  const snapshotVersion = dv.getUint32(20, true)
  const recordSize = buf[24]
  if (recordSize !== HEADER_SIZE) throw new Error('asset: bad record size')
  const bodyHash = buf.slice(25, 57)
  const body = buf.slice(64)
  if (body.length !== recordCount * HEADER_SIZE) {
    throw new Error('asset: body length mismatch')
  }
  if (!bytesEqual(sha256(body), bodyHash)) {
    throw new Error('asset: body hash mismatch (corrupt/tampered)')
  }
  if (checkpointHeight - floorHeight + 1 !== recordCount) {
    throw new Error('asset: height span/recordCount mismatch')
  }
  return { floorHeight, checkpointHeight, recordCount, snapshotVersion, body }
}

interface Meta {
  floorHeight: number
  validatedTipHeight: number
  snapshotVersion: number
  compactSha256: string
}

/* ---------------- header source (tail sync) ---------------- */

async function fetchText(path: string): Promise<string> {
  let lastErr: unknown
  for (const base of requireHeaderSources()) {
    for (let i = 0; i < 3; i++) {
      try {
        const r = await fetch(base + path)
        if (r.status === 429) {
          await new Promise((s) => setTimeout(s, 1500))
          continue
        }
        if (!r.ok) throw new Error(`HTTP ${r.status}`)
        return (await r.text()).trim()
      } catch (e) {
        lastErr = e
        await new Promise((s) => setTimeout(s, 300 * (i + 1)))
      }
    }
  }
  throw new Error(`fetchText failed ${path}: ${String(lastErr)}`)
}

async function fetchRawHeader(height: number): Promise<Uint8Array> {
  const hash = await fetchText(`/block-height/${height}`)
  const hex = await fetchText(`/block/${hash}/header`)
  const b = hexToBytes(hex)
  if (b.length !== HEADER_SIZE) throw new Error(`bad header @${height}`)
  return b
}

/* ---------------- the store ---------------- */

export interface HeaderStoreOpts {
  kv?: OtsKv
  /** Override asset fetch (tests). Default: same-origin /ots-headers/. */
  fetchAsset?: (filename: string) => Promise<Uint8Array>
  /** Override tip discovery (tests). */
  getNetworkTip?: () => Promise<number>
  /** Override per-height raw header fetch (tests). */
  getRawHeader?: (height: number) => Promise<Uint8Array>
  /** Skip the defense-in-depth multi-source checkpoint cross-check
   *  (tests/offline). Default attempts it, tolerant of unreachable. */
  skipCrossCheck?: boolean
  /** Baked trust anchor. Default: the generated production module. */
  checkpoint?: CheckpointConstants
}

export class HeaderStore {
  private kv: OtsKv
  private opts: HeaderStoreOpts
  private ckpt: CheckpointConstants
  private compact: Uint8Array | null = null
  private floor = 0
  private tip = 0
  private readyP: Promise<void> | null = null

  constructor(opts: HeaderStoreOpts = {}) {
    this.opts = opts
    this.kv = opts.kv ?? pickKv()
    this.ckpt = opts.checkpoint ?? DEFAULT_CHECKPOINT
  }

  floorHeight(): number {
    return this.floor
  }
  tipHeight(): number {
    return this.tip
  }

  /** {merkleRoot(32, raw order), time} for a validated height, else null. */
  get(height: number): { merkleRoot: Uint8Array; time: number } | null {
    if (!this.compact) return null
    if (height < this.floor || height > this.tip) return null
    const off = (height - this.floor) * COMPACT_RECORD_SIZE
    const merkleRoot = this.compact.slice(off, off + 32)
    const dv = new DataView(
      this.compact.buffer,
      this.compact.byteOffset + off + 32,
      4,
    )
    return { merkleRoot, time: dv.getUint32(0, true) }
  }

  ensureReady(): Promise<void> {
    if (!this.readyP) this.readyP = this.init()
    return this.readyP
  }

  private async init(): Promise<void> {
    let loaded = false
    try {
      loaded = await this.tryLoad()
    } catch {
      /* corrupt/foreign persisted store → re-bootstrap (self-heal) */
    }
    if (!loaded) await this.bootstrap()
    // Forward-tail sync is BEST-EFFORT. Older proofs verify against the
    // already-validated static window with zero network dependency; a
    // blocked/failed tail sync (offline, CORS, no header sources, forged
    // tail) must neither discard the valid store nor block readiness.
    // Security is preserved: a bad tail throws inside tailSync before
    // any state mutation, so the tip stays pinned at the checkpoint and
    // forged heights are simply never served.
    try {
      await this.tailSync()
    } catch {
      /* usable without the live tail */
    }
  }

  /** Load path. Returns true if a valid persisted store was adopted. */
  private async tryLoad(): Promise<boolean> {
    const metaRaw = await this.kv.read(K_META)
    const compact = await this.kv.read(K_COMPACT)
    if (!metaRaw || !compact) return false
    const meta: Meta = JSON.parse(new TextDecoder().decode(metaRaw))
    if (meta.snapshotVersion < this.ckpt.SNAPSHOT_VERSION) return false // stale
    if (bytesToHex(sha256(compact)) !== meta.compactSha256) return false
    // re-self-verify the baked checkpoint anchor every load
    if (
      bytesToHex(sha256d(hexToBytes(this.ckpt.CHECKPOINT_HEADER_HEX))) !==
      this.ckpt.CHECKPOINT_HASH_HEX
    ) {
      throw new Error('baked checkpoint self-verify failed')
    }
    this.compact = compact
    this.floor = meta.floorHeight
    this.tip = meta.validatedTipHeight
    return true
  }

  private async defaultFetchAsset(filename: string): Promise<Uint8Array> {
    const r = await fetch(`/ots-headers/${filename}`)
    if (!r.ok) throw new Error(`asset fetch HTTP ${r.status}`)
    return new Uint8Array(await r.arrayBuffer())
  }

  private async crossCheckCheckpoint(): Promise<void> {
    if (this.opts.skipCrossCheck) return
    // baked hash is sha256d raw hex; explorers return DISPLAY (reversed)
    const display = bytesToHex(
      hexToBytes(this.ckpt.CHECKPOINT_HASH_HEX).reverse(),
    )
    let agreed = 0
    for (const base of requireHeaderSources()) {
      try {
        const r = await fetch(`${base}/block-height/${this.ckpt.CHECKPOINT_HEIGHT}`)
        if (!r.ok) continue
        const h = (await r.text()).trim()
        if (h !== display) {
          throw new Error('CHECKPOINT_CROSSCHECK_MISMATCH')
        }
        agreed++
      } catch (e) {
        if (String(e).includes('MISMATCH')) throw e
        /* unreachable source: tolerate (availability-only) */
      }
    }
    // agreed===0 → all sources unreachable: allowed (local validation
    // below is the real guarantee; cross-check is defense-in-depth).
  }

  /** Bootstrap path: fetch asset, fully validate, compact, persist. */
  private async bootstrap(): Promise<void> {
    const fetchAsset =
      this.opts.fetchAsset ?? this.defaultFetchAsset.bind(this)
    const buf = await fetchAsset(this.ckpt.ASSET_FILENAME)
    const a = parseAsset(buf) // includes bodySHA256 fast-fail

    // Generalized loader: the COMPILED baked checkpoint is a FIXED,
    // immovable deep trust anchor. The asset floor must match it
    // exactly; the asset TOP (`a.checkpointHeight`) may be AT or ABOVE
    // CHECKPOINT_HEIGHT — i.e. the static window can be periodically
    // extended forward (out-of-band re-bake) while the trust anchor
    // never moves. When top === CHECKPOINT_HEIGHT this reduces EXACTLY
    // to the previous top-anchored behaviour (strict generalization).
    if (a.floorHeight !== this.ckpt.ASSET_FLOOR_HEIGHT) {
      throw new Error('asset floor != baked constant')
    }
    if (a.checkpointHeight < this.ckpt.CHECKPOINT_HEIGHT) {
      throw new Error('asset top below baked checkpoint')
    }
    // self-verify the fixed baked checkpoint header <-> hash
    if (
      bytesToHex(sha256d(hexToBytes(this.ckpt.CHECKPOINT_HEADER_HEX))) !==
      this.ckpt.CHECKPOINT_HASH_HEX
    ) {
      throw new Error('baked checkpoint self-verify failed')
    }
    // The asset MUST contain the fixed baked checkpoint header at
    // EXACTLY CHECKPOINT_HEIGHT (the interior trust anchor). Index
    // bounds are guaranteed by the two checks above (floor exact +
    // top >= CHECKPOINT_HEIGHT ⇒ 0 <= ckptIdx <= recordCount-1).
    const ckptIdx = this.ckpt.CHECKPOINT_HEIGHT - a.floorHeight
    const ckptRec = a.body.slice(
      ckptIdx * HEADER_SIZE,
      (ckptIdx + 1) * HEADER_SIZE,
    )
    if (!bytesEqual(ckptRec, hexToBytes(this.ckpt.CHECKPOINT_HEADER_HEX))) {
      throw new Error(
        'asset does not contain the baked checkpoint header at its height',
      )
    }
    await this.crossCheckCheckpoint()

    // Independent validation of the WHOLE window floor..top
    // (PoW/linkage/retarget). No top anchor: the trust anchor is the
    // INTERIOR checkpoint match above, and chain linkage propagates it
    // across every header in both directions (equivalent to the old
    // top-anchor when top === checkpoint). The post-validation hash
    // assertion makes the anchor explicit (belt & suspenders).
    const headers: HeaderView[] = []
    for (let i = 0; i < a.recordCount; i++) {
      headers.push(
        parseHeader(a.body.slice(i * HEADER_SIZE, (i + 1) * HEADER_SIZE)),
      )
    }
    validateHeaderChain({
      headers,
      startHeight: a.floorHeight,
      allowUncheckedFirstBoundary: a.floorHeight % RETARGET_INTERVAL === 0,
    })
    if (
      !bytesEqual(
        headers[ckptIdx].hash,
        hexToBytes(this.ckpt.CHECKPOINT_HASH_HEX),
      )
    ) {
      throw new Error('validated chain does not anchor to baked checkpoint')
    }

    // Compact (merkleRoot raw 32 + time LE 4) and persist.
    const compact = new Uint8Array(a.recordCount * COMPACT_RECORD_SIZE)
    for (let i = 0; i < a.recordCount; i++) {
      const h = headers[i]
      const off = i * COMPACT_RECORD_SIZE
      compact.set(h.merkleRoot, off)
      const dv = new DataView(compact.buffer, off + 32, 4)
      dv.setUint32(0, h.time, true)
    }
    this.compact = compact
    this.floor = a.floorHeight
    this.tip = a.checkpointHeight

    // retain last TRAILING_FULL_HEADERS raw headers (tail-sync context)
    const keep = Math.min(TRAILING_FULL_HEADERS, a.recordCount)
    const trailing = a.body.slice(a.body.length - keep * HEADER_SIZE)

    await this.kv.write(K_COMPACT, compact)
    await this.kv.write(K_TRAILING, trailing)
    await this.persistMeta()
  }

  private async persistMeta(): Promise<void> {
    const meta: Meta = {
      floorHeight: this.floor,
      validatedTipHeight: this.tip,
      snapshotVersion: this.ckpt.SNAPSHOT_VERSION,
      compactSha256: bytesToHex(sha256(this.compact!)),
    }
    await this.kv.write(
      K_META,
      new TextEncoder().encode(JSON.stringify(meta)),
    )
  }

  /** Forward tail sync: validate [tip+1 .. networkTip-CONF] forward. */
  private async tailSync(): Promise<void> {
    const getTip = this.opts.getNetworkTip
    if (!getTip) return // no tip source configured (offline/tests) → skip
    const getHeader = this.opts.getRawHeader ?? fetchRawHeader

    const networkTip = await getTip()
    const target = networkTip - CONFIRMATIONS_REQUIRED
    if (target <= this.tip) return

    // leading context = retained trailing full headers (so any boundary
    // in the new range has its period-start in-array). They were
    // already validated; re-included for context + re-validated cheaply.
    const trailing = await this.kv.read(K_TRAILING)
    if (!trailing) throw new Error('tailSync: missing trailing buffer')
    const ctxCount = trailing.length / HEADER_SIZE
    const ctxStart = this.tip - ctxCount + 1

    const views: HeaderView[] = []
    for (let i = 0; i < ctxCount; i++) {
      views.push(
        parseHeader(trailing.slice(i * HEADER_SIZE, (i + 1) * HEADER_SIZE)),
      )
    }
    const newRaw: Uint8Array[] = []
    for (let h = this.tip + 1; h <= target; h++) {
      const raw = await getHeader(h)
      newRaw.push(raw)
      views.push(parseHeader(raw))
    }

    validateHeaderChain({
      headers: views,
      startHeight: ctxStart,
      // first ctx header may be a boundary whose period-start predates
      // the retained buffer; it was already validated previously.
      allowUncheckedFirstBoundary: true,
    })

    // append compacted new records
    const grown = new Uint8Array(
      this.compact!.length + newRaw.length * COMPACT_RECORD_SIZE,
    )
    grown.set(this.compact!)
    for (let i = 0; i < newRaw.length; i++) {
      const v = parseHeader(newRaw[i])
      const off = this.compact!.length + i * COMPACT_RECORD_SIZE
      grown.set(v.merkleRoot, off)
      new DataView(grown.buffer, off + 32, 4).setUint32(0, v.time, true)
    }
    this.compact = grown
    this.tip = target

    // slide retained trailing window
    const allViews = views // ctx + new, contiguous, validated
    const keep = Math.min(TRAILING_FULL_HEADERS, allViews.length)
    const slid = new Uint8Array(keep * HEADER_SIZE)
    for (let i = 0; i < keep; i++) {
      slid.set(allViews[allViews.length - keep + i].raw, i * HEADER_SIZE)
    }
    await this.kv.write(K_COMPACT, this.compact)
    await this.kv.write(K_TRAILING, slid)
    await this.persistMeta()
  }
}

export { CONTENT_FLOOR }
