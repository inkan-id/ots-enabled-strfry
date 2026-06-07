// src/lib/ots/headerWindowFile.ts
//
// Pure, testable header-window .bin assembly + extraction, shared by
// the release-build tool and the unit suite. Determinism invariant:
// the body is just the raw 80-byte headers concatenated in height
// order, so an INCREMENTAL build (reuse the prior artifact's bytes +
// append only the newly-fetched delta) yields a file BYTE-IDENTICAL
// to a full re-fetch of the same [from..to] range. That is what makes
// "don't re-fetch from Nov 2025 every release" safe.

import { sha256, bytesToHex } from './primitives'
import { parseAsset } from './headerStore'
import {
  HEADER_SIZE,
  ASSET_FORMAT_VERSION,
} from './constants'

/** Assemble the versioned .bin (64-byte preamble + raw-header body). */
export function buildWindowBin(
  floorHeight: number,
  checkpointHeight: number,
  rawHeaders: Uint8Array[],
): Uint8Array {
  const recordCount = rawHeaders.length
  const snapshotVersion = checkpointHeight // monotonic + deterministic
  const body = new Uint8Array(recordCount * HEADER_SIZE)
  for (let i = 0; i < recordCount; i++) {
    if (rawHeaders[i].length !== HEADER_SIZE) {
      throw new Error(`buildWindowBin: header ${i} not ${HEADER_SIZE} bytes`)
    }
    body.set(rawHeaders[i], i * HEADER_SIZE)
  }
  const bodyHash = sha256(body)

  const preamble = new Uint8Array(64)
  const dv = new DataView(preamble.buffer)
  preamble.set(new TextEncoder().encode('INKHDR'), 0)
  preamble[6] = ASSET_FORMAT_VERSION
  preamble[7] = 0x00
  dv.setUint32(8, floorHeight, true)
  dv.setUint32(12, checkpointHeight, true)
  dv.setUint32(16, recordCount, true)
  dv.setUint32(20, snapshotVersion, true)
  preamble[24] = HEADER_SIZE
  preamble.set(bodyHash, 25) // 25..57
  // 57..64 reserved (zero)

  const out = new Uint8Array(64 + body.length)
  out.set(preamble, 0)
  out.set(body, 64)
  return out
}

/**
 * Parse + integrity-check a .bin (via parseAsset, which verifies the
 * embedded body SHA-256) and return its raw 80-byte headers in height
 * order, plus its bounds. Use this to REUSE a prior committed artifact
 * incrementally (the caller must still re-run validateHeaderChain over
 * the extracted headers — extraction proves only file integrity, not
 * PoW; we never blindly trust the committed bytes).
 */
export function extractRawHeaders(assetBuf: Uint8Array): {
  floorHeight: number
  checkpointHeight: number
  rawHeaders: Uint8Array[]
} {
  const a = parseAsset(assetBuf)
  const rawHeaders: Uint8Array[] = []
  for (let i = 0; i < a.recordCount; i++) {
    rawHeaders.push(a.body.slice(i * HEADER_SIZE, (i + 1) * HEADER_SIZE))
  }
  return {
    floorHeight: a.floorHeight,
    checkpointHeight: a.checkpointHeight,
    rawHeaders,
  }
}

/** `sha256sum`-compatible sidecar line for a built .bin. */
export function sha256SidecarLine(
  binBytes: Uint8Array,
  filename: string,
): string {
  return `${bytesToHex(sha256(binBytes))}  ${filename}\n`
}
