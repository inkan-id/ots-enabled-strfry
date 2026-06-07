// src/lib/ots/leaf.ts
//
// Recompute the OTS leaf for a kind-31045 reference (d-tag = event id,
// s-tag = event sig). Dual encoding for the migration window:
//   - nip-3b      : sha256( id_bytes || sig_bytes )   [96 raw bytes]
//   - legacy-31045: sha256( JSON.stringify({ID,sig}) ) [original 2024]
// Candidates returned NIP-3B first; the verifier accepts whichever
// matches the proof's committed leaf. Mirrors the backend
// `k31045LeafEncoding.js` (same two encodings) but pure-browser.

import { sha256, hexToBytes, concatBytes, bytesToHex } from './primitives'

export type LeafEncoding = 'nip-3b' | 'legacy-31045'

export interface LeafCandidate {
  encoding: LeafEncoding
  /** 32-byte leaf digest. */
  bytes: Uint8Array
  hex: string
}

export function computeNip3bLeaf(idHex: string, sigHex: string): Uint8Array {
  return sha256(concatBytes(hexToBytes(idHex), hexToBytes(sigHex)))
}

export function computeLegacyLeaf(idHex: string, sigHex: string): Uint8Array {
  // JSON.stringify({ID, sig}) — no spaces, key order ID then sig,
  // exactly what the original 2024 backend hashed.
  const json = JSON.stringify({ ID: idHex, sig: sigHex })
  return sha256(new TextEncoder().encode(json))
}

/** Candidates in preferred order: NIP-3B first, legacy fallback. */
export function computeLeafCandidates(
  idHex: string,
  sigHex: string,
): LeafCandidate[] {
  const nip3b = computeNip3bLeaf(idHex, sigHex)
  const legacy = computeLegacyLeaf(idHex, sigHex)
  return [
    { encoding: 'nip-3b', bytes: nip3b, hex: bytesToHex(nip3b) },
    { encoding: 'legacy-31045', bytes: legacy, hex: bytesToHex(legacy) },
  ]
}
