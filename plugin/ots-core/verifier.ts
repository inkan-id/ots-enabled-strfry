// src/lib/ots/verifier.ts
//
// Phase 4 — verifier composition. Given a kind-31045 reference
// (d-tag = referenced event id, s-tag = referenced event sig) and the
// `.ots` blob (base64 of the event `content`), produces the verdict
// TRICHOTOMY against the locally-validated header chain:
//
//   VALID        — a Bitcoin attestation's terminal value equals the
//                  merkle root of that block in our locally-validated
//                  chain; time anchor = that block's (locally
//                  validated) timestamp. Leaf binds this (id,sig)
//                  under nip-3b or legacy-31045.
//   INVALID      — proof's leaf doesn't bind this (id,sig) under any
//                  known encoding, OR an in-range Bitcoin attestation
//                  commits to a merkle root different from the real
//                  block (forged / bogus association).
//   UNVERIFIABLE — calendar-pending (no Bitcoin yet); OR anchored
//                  outside the local store range (below content floor
//                  / not yet enough confirmations / store behind) —
//                  store-miss is NOT forgery; OR unsupported
//                  file-hash-op.
//
// "don't trust, verify": no hub, no explorer trust — only the locally
// PoW/linkage/retarget-validated header chain (HeaderStore).

import { walkOts } from './otsWalk'
import { computeLeafCandidates, LeafEncoding } from './leaf'
import { bytesEqual, bytesToHex } from './primitives'
import type { HeaderStore } from './headerStore'
import { CONTENT_FLOOR } from './constants'

export type Verdict = 'VALID' | 'INVALID' | 'UNVERIFIABLE'

export interface OtsVerifyResult {
  verdict: Verdict
  reason: string
  bitcoinHeight?: number
  /** Locally-validated block timestamp = the objective time anchor. */
  timeAnchorUnix?: number
  leafEncoding?: LeafEncoding
  pendingCalendars?: string[]
  /** ALL Bitcoin attestation heights claimed by this proof, sorted
   *  ascending. Empty / undefined when the proof has no BTC attestation
   *  (e.g. calendar-pending). Populated on every return path that
   *  consults the header store, so the plugin can sub-classify
   *  UNVERIFIABLE into pending-storemiss vs pending-calendar. */
  attestationHeights?: number[]
  /** Local header store's tip height at verification time. Undefined
   *  when the verifier returned before calling `ensureReady()` (e.g.
   *  pure calendar-pending). */
  localTip?: number
  /** Local header store's floor height at verification time. Same
   *  undefined-when-not-ready semantic as `localTip`. */
  localFloor?: number
}

export interface VerifyInput {
  /** d-tag: referenced event id (hex). */
  referenceEventId: string
  /** s-tag: referenced event signature (hex). */
  referenceEventSig: string
  /** base64 of the kind-31045 event `content` (the .ots blob). */
  otsBase64: string
  store: HeaderStore
}

function b64ToBytes(s: string): Uint8Array {
  if (typeof atob === 'function') {
    const bin = atob(s)
    const out = new Uint8Array(bin.length)
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
    return out
  }
  // Node
  return Uint8Array.from(Buffer.from(s, 'base64'))
}

export async function verifyOtsAgainstLocalHeaders(
  input: VerifyInput,
): Promise<OtsVerifyResult> {
  let blob: Uint8Array
  try {
    blob = b64ToBytes(input.otsBase64)
  } catch {
    return { verdict: 'INVALID', reason: 'ots content is not valid base64' }
  }

  let walked
  try {
    walked = walkOts(blob)
  } catch (e) {
    // structural corruption / unknown opcode — fail-closed
    return { verdict: 'INVALID', reason: `malformed .ots: ${String(e)}` }
  }

  if (!walked.fileHashOpSupported) {
    return {
      verdict: 'UNVERIFIABLE',
      reason: 'unsupported OTS file-hash-op (not SHA-256)',
    }
  }

  // Leaf must bind this (id, sig) under a known encoding.
  const cands = computeLeafCandidates(
    input.referenceEventId,
    input.referenceEventSig,
  )
  const leafHex = bytesToHex(walked.leaf)
  const matched = cands.find((c) => c.hex === leafHex)
  if (!matched) {
    return {
      verdict: 'INVALID',
      reason:
        'proof leaf does not bind this event id+sig (neither nip-3b nor legacy-31045)',
    }
  }

  if (walked.bitcoin.length === 0) {
    return {
      verdict: 'UNVERIFIABLE',
      reason: 'calendar-pending: no Bitcoin attestation yet',
      leafEncoding: matched.encoding,
      pendingCalendars: walked.pending,
    }
  }

  await input.store.ensureReady()
  const floor = input.store.floorHeight()
  const tip = input.store.tipHeight()

  // All claimed BTC attestation heights, sorted ascending — exposed on
  // every return path below so the plugin can sub-classify UNVERIFIABLE.
  const attestationHeights = walked.bitcoin
    .map((a) => a.height)
    .sort((a, b) => a - b)

  // Examine all Bitcoin attestations. A confirmed in-range MISMATCH is
  // forgery and dominates. Otherwise the earliest in-range MATCH wins.
  let bestMatch: { height: number; time: number } | null = null
  let anyInRange = false
  for (const att of walked.bitcoin.sort((a, b) => a.height - b.height)) {
    if (att.height < CONTENT_FLOOR || att.height < floor) {
      continue // older than what we ship — store-miss, not forgery
    }
    if (att.height > tip) {
      continue // too recent / store behind — store-miss, not forgery
    }
    const rec = input.store.get(att.height)
    if (!rec) continue // store-miss
    anyInRange = true
    if (bytesEqual(att.terminalMerkleRoot, rec.merkleRoot)) {
      if (!bestMatch || att.height < bestMatch.height) {
        bestMatch = { height: att.height, time: rec.time }
      }
    } else {
      // in-range, real block, but proof commits to a different merkle
      // root → forged/bogus. Hard fail dominates.
      return {
        verdict: 'INVALID',
        reason: `Bitcoin attestation at height ${att.height} commits to a merkle root that is NOT this block's merkle root (forged)`,
        bitcoinHeight: att.height,
        leafEncoding: matched.encoding,
        attestationHeights,
        localTip: tip,
        localFloor: floor,
      }
    }
  }

  if (bestMatch) {
    return {
      verdict: 'VALID',
      reason: 'OTS proof verified against locally-validated Bitcoin headers',
      bitcoinHeight: bestMatch.height,
      timeAnchorUnix: bestMatch.time,
      leafEncoding: matched.encoding,
      pendingCalendars:
        walked.pending.length > 0 ? walked.pending : undefined,
      attestationHeights,
      localTip: tip,
      localFloor: floor,
    }
  }

  return {
    verdict: 'UNVERIFIABLE',
    reason: anyInRange
      ? 'Bitcoin attestation height present but unresolved'
      : 'Bitcoin attestation outside local header range (below content floor / too recent / store behind) — not forged, just unverifiable here',
    leafEncoding: matched.encoding,
    pendingCalendars:
      walked.pending.length > 0 ? walked.pending : undefined,
    attestationHeights,
    localTip: tip,
    localFloor: floor,
  }
}
