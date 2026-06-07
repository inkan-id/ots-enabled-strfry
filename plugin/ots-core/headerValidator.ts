// src/lib/ots/headerValidator.ts
//
// THE shared Bitcoin (mainnet) header-chain validator. Used identically
// by the release-build tool (Node) and the client (browser). Bitcoin
// MAINNET only — no testnet 20-min min-difficulty rule anywhere.
//
// Embeds the otsuite-mobile audit MUST-FIXes / refinements
// (OTS_UPDATES/pillar2_header_chain_design.md "otsuite-mobile AUDIT"):
//  * nBits decode: exp<=3 right-shift branch; sign-bit & overflow &
//    zero-mantissa rejected.
//  * PoW: hash interpreted little-endian as a bigint, must be <= target.
//  * Retarget at boundary h (h % 2016 == 0): actualTimespan =
//    time[h-1] - time[h-2016] (2015 intervals over 2016 blocks —
//    Bitcoin-Core-exact, consensus-frozen). MUST-FIX 1.
//  * Clamp ORDER: clamp timespan to [TT/4, TT*4] FIRST, recompute
//    target, THEN clamp to POW_LIMIT.
//  * Difficulty compared as Core does: GetCompact(newTarget) === bits.
//  * MTP (median-time-past) intentionally NOT checked (window is
//    PoW-self-validating; we never ingest peer headers raw).

import { sha256d, bytesEqual } from './primitives'
import {
  POW_LIMIT,
  RETARGET_INTERVAL,
  TARGET_TIMESPAN,
  HEADER_SIZE,
} from './constants'

export interface HeaderView {
  raw: Uint8Array // 80 bytes
  version: number
  prevHash: Uint8Array // 32 bytes, raw order
  merkleRoot: Uint8Array // 32 bytes, raw header order (bytes 36..68)
  time: number // header timestamp, LE uint32 (bytes 68..72)
  bits: number // compact difficulty, LE uint32 (bytes 72..76)
  nonce: number
  hash: Uint8Array // sha256d(raw), 32 bytes raw order
}

export function parseHeader(raw: Uint8Array): HeaderView {
  if (raw.length !== HEADER_SIZE) throw new Error('header: not 80 bytes')
  const dv = new DataView(raw.buffer, raw.byteOffset, raw.byteLength)
  return {
    raw,
    version: dv.getUint32(0, true),
    prevHash: raw.slice(4, 36),
    merkleRoot: raw.slice(36, 68),
    time: dv.getUint32(68, true),
    bits: dv.getUint32(72, true),
    nonce: dv.getUint32(76, true),
    hash: sha256d(raw),
  }
}

/** Compact nBits -> 256-bit target (Bitcoin Core SetCompact). */
export function bitsToTarget(bits: number): bigint {
  const nSize = bits >>> 24
  const nWord = BigInt(bits & 0x007fffff)
  if (nWord === 0n) throw new Error('bits: zero mantissa (target 0)')
  const negative = (bits & 0x00800000) !== 0
  const overflow =
    nSize > 34 ||
    (nWord > 0xffn && nSize > 33) ||
    (nWord > 0xffffn && nSize > 32)
  if (negative) throw new Error('bits: negative target')
  if (overflow) throw new Error('bits: target overflow')
  return nSize <= 3
    ? nWord >> BigInt(8 * (3 - nSize))
    : nWord << BigInt(8 * (nSize - 3))
}

function bitLength(n: bigint): number {
  if (n === 0n) return 0
  return n.toString(2).length
}

/** 256-bit target -> compact nBits (Bitcoin Core GetCompact, fNegative=false). */
export function targetToBits(target: bigint): number {
  if (target === 0n) return 0
  let nSize = Math.floor((bitLength(target) + 7) / 8)
  let nCompact: number
  if (nSize <= 3) {
    nCompact = Number(target << BigInt(8 * (3 - nSize)))
  } else {
    nCompact = Number(target >> BigInt(8 * (nSize - 3)))
  }
  if (nCompact & 0x00800000) {
    nCompact >>= 8
    nSize += 1
  }
  return ((nCompact & 0x007fffff) | (nSize << 24)) >>> 0
}

/** Hash as a little-endian 256-bit integer (Bitcoin PoW comparison). */
export function hashToInt(hash32: Uint8Array): bigint {
  let v = 0n
  for (let i = 31; i >= 0; i--) v = (v << 8n) | BigInt(hash32[i])
  return v
}

export function headerMeetsPow(h: HeaderView): boolean {
  const target = bitsToTarget(h.bits)
  if (target <= 0n || target > POW_LIMIT) return false
  return hashToInt(h.hash) <= target
}

/**
 * Expected compact bits at a retarget boundary.
 * @param oldBits  bits in force during the closing epoch (= bits of block h-1)
 * @param firstTime time of block h-2016 (period start)  [MUST-FIX 1]
 * @param lastTime  time of block h-1   (period end)     [MUST-FIX 1]
 */
export function expectedRetargetBits(
  oldBits: number,
  firstTime: number,
  lastTime: number,
): number {
  let actualTimespan = lastTime - firstTime
  // Clamp ORDER: timespan first ...
  const lo = Math.floor(TARGET_TIMESPAN / 4)
  const hi = TARGET_TIMESPAN * 4
  if (actualTimespan < lo) actualTimespan = lo
  if (actualTimespan > hi) actualTimespan = hi
  // ... recompute target ...
  const oldTarget = bitsToTarget(oldBits)
  let newTarget =
    (oldTarget * BigInt(actualTimespan)) / BigInt(TARGET_TIMESPAN)
  // ... THEN clamp to POW_LIMIT.
  if (newTarget > POW_LIMIT) newTarget = POW_LIMIT
  return targetToBits(newTarget)
}

export interface ValidateOpts {
  /** Contiguous full 80-byte headers, ascending height. */
  headers: HeaderView[]
  /** Height of headers[0]. */
  startHeight: number
  /**
   * If headers[0] is NOT the genesis/asset-floor anchor, its prevHash
   * must equal this (the already-validated parent tip hash). Used by
   * the forward tail-sync. Omit for the top-anchored asset window.
   */
  expectedFirstPrevHash?: Uint8Array
  /**
   * The LAST header's hash MUST equal this (the trusted baked
   * checkpoint). Used for the shipped asset window: trust flows DOWN
   * from this verified anchor while PoW/linkage/retarget validate the
   * interior. Omit for tail-sync (trust flows UP from the validated
   * parent).
   */
  anchorLastHash?: Uint8Array
  /**
   * Skip the retarget check for a boundary ONLY when that boundary ==
   * startHeight (its period-start height-2016 sits below the supplied
   * array). True for the asset window (startHeight = ASSET_LOWER_BOUND
   * is a 2016 boundary; accepted as anchor-relative starting
   * difficulty — correctness transitively assured by every later
   * validated retarget + linkage up to the trusted checkpoint). Also
   * set by tail-sync when the first supplied (already-validated,
   * re-included for context) header is a boundary. Every OTHER
   * boundary MUST be fully checked, so callers must supply >= 2016
   * headers of leading context before the first boundary they need
   * checked. (MUST-FIX 2.)
   */
  allowUncheckedFirstBoundary?: boolean
}

export interface ValidateResult {
  tipHeight: number
  tipHash: Uint8Array
}

/**
 * Validate a contiguous header chain. Throws on ANY violation
 * (caller treats a throw as INVALID / structural-failure). On success
 * returns the validated tip.
 */
export function validateHeaderChain(opts: ValidateOpts): ValidateResult {
  const { headers, startHeight } = opts
  if (headers.length === 0) throw new Error('validate: empty')

  for (let i = 0; i < headers.length; i++) {
    const h = headers[i]
    const height = startHeight + i

    // 1) PoW
    if (!headerMeetsPow(h)) {
      throw new Error(`validate: PoW fail at height ${height}`)
    }

    // 2) linkage
    if (i > 0) {
      if (!bytesEqual(h.prevHash, headers[i - 1].hash)) {
        throw new Error(`validate: linkage break at height ${height}`)
      }
    } else if (opts.expectedFirstPrevHash) {
      if (!bytesEqual(h.prevHash, opts.expectedFirstPrevHash)) {
        throw new Error('validate: first header does not link to parent')
      }
    }

    // 3) difficulty
    if (height % RETARGET_INTERVAL === 0) {
      const periodStartIdx = height - RETARGET_INTERVAL - startHeight
      const prevH = i > 0 ? headers[i - 1] : undefined // block height-1
      const haveContext = periodStartIdx >= 0 && prevH !== undefined
      if (!haveContext) {
        if (height === startHeight && opts.allowUncheckedFirstBoundary) {
          // anchor-relative starting difficulty (MUST-FIX 2). OK.
        } else {
          throw new Error(
            `validate: missing >=2016 leading context for boundary ${height}`,
          )
        }
      } else {
        const firstTime = headers[periodStartIdx].time // time[height-2016]
        const lastTime = prevH.time // time[height-1]   (MUST-FIX 1)
        const oldBits = prevH.bits // difficulty of closing epoch
        const expected = expectedRetargetBits(oldBits, firstTime, lastTime)
        if (h.bits !== expected) {
          throw new Error(
            `validate: bad retarget at ${height}: got 0x${h.bits.toString(
              16,
            )} expected 0x${expected.toString(16)}`,
          )
        }
      }
    } else if (i > 0) {
      // within an epoch difficulty is constant
      if (h.bits !== headers[i - 1].bits) {
        throw new Error(`validate: bits changed off-boundary at ${height}`)
      }
    }
  }

  if (opts.anchorLastHash) {
    const last = headers[headers.length - 1]
    if (!bytesEqual(last.hash, opts.anchorLastHash)) {
      throw new Error('validate: chain top does not match trusted checkpoint')
    }
  }

  const tipIdx = headers.length - 1
  return {
    tipHeight: startHeight + tipIdx,
    tipHash: headers[tipIdx].hash,
  }
}
