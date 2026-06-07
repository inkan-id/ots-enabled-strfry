// src/lib/ots/otsWalk.ts
//
// Clean-room OpenTimestamps `.ots` proof walker. Reimplemented from the
// documented wire format (no LGPL code). Spec surface enumerated
// empirically on real kind-31045 proofs (anchored + pending + both leaf
// encodings).
//
// Handles ONLY what real proofs use:
//   envelope: 31-byte magic + varuint version + file-hash-op + digest
//   ops: 0x08 SHA256, 0xf0 APPEND, 0xf1 PREPEND
//   control: 0xff N-way fork
//   attestations: BitcoinBlockHeader (0588960d73d71901 -> height),
//                 Pending (83dfe30d2ef90c8e -> calendar URI)
//
// Fail-closed: an UNKNOWN OPCODE throws (malformed/hostile — it would
// change message computation, unsafe to continue). An UNKNOWN
// ATTESTATION is skipped (different-chain anchor, e.g. Litecoin; its
// payload is length-prefixed so skipping is safe and Bitcoin/Pending
// branches still process). A non-SHA256 file-hash-op yields
// fileHashOpSupported=false (caller -> UNVERIFIABLE, not INVALID).

import { Reader, sha256, concatBytes } from './primitives'

const MAGIC = new Uint8Array([
  0x00, 0x4f, 0x70, 0x65, 0x6e, 0x54, 0x69, 0x6d, 0x65, 0x73, 0x74, 0x61,
  0x6d, 0x70, 0x73, 0x00, 0x00, 0x50, 0x72, 0x6f, 0x6f, 0x66, 0x00, 0xbf,
  0x89, 0xe2, 0xe8, 0x84, 0xe8, 0x92, 0x94,
])

const OP_SHA256 = 0x08
const OP_APPEND = 0xf0
const OP_PREPEND = 0xf1
const ATTESTATION = 0x00
const FORK = 0xff

const TAG_BITCOIN = '0588960d73d71901'
const TAG_PENDING = '83dfe30d2ef90c8e'

export interface BitcoinAttestation {
  /** Bitcoin block height the proof commits to. */
  height: number
  /**
   * The message value at the attestation node = the claimed Bitcoin
   * block merkle root, in RAW header byte order (NEVER reversed).
   */
  terminalMerkleRoot: Uint8Array
}

export interface OtsWalkResult {
  /** True iff the file-hash-op was SHA-256 (the only supported one). */
  fileHashOpSupported: boolean
  /** The submitted digest (the leaf the proof starts from). */
  leaf: Uint8Array
  /** Every Bitcoin attestation found across all fork branches. */
  bitcoin: BitcoinAttestation[]
  /** Calendar URIs of every Pending attestation found. */
  pending: string[]
}

function tagHex(b: Uint8Array): string {
  let s = ''
  for (let i = 0; i < b.length; i++) s += b[i].toString(16).padStart(2, '0')
  return s
}

/**
 * Walk a `.ots` blob. Throws on structural corruption / unknown
 * opcode (fail-closed). Returns all Bitcoin + Pending attestations.
 */
export function walkOts(blob: Uint8Array): OtsWalkResult {
  const r = new Reader(blob)

  const magic = r.bytes(MAGIC.length)
  for (let i = 0; i < MAGIC.length; i++) {
    if (magic[i] !== MAGIC[i]) throw new Error('ots: bad magic')
  }
  r.varuint() // major version (1); value not otherwise used

  const fileHashOp = r.u8()
  if (fileHashOp !== OP_SHA256) {
    // Valid OTS, but not a hash we can verify. Not INVALID.
    return { fileHashOpSupported: false, leaf: new Uint8Array(0), bitcoin: [], pending: [] }
  }
  const leaf = r.bytes(32).slice()

  const bitcoin: BitcoinAttestation[] = []
  const pending: string[] = []

  const doNode = (tag: number, msg: Uint8Array): void => {
    if (tag === ATTESTATION) {
      const attTag = tagHex(r.bytes(8))
      const payload = r.varbytes()
      if (attTag === TAG_BITCOIN) {
        const height = new Reader(payload).varuint()
        bitcoin.push({ height, terminalMerkleRoot: msg.slice() })
      } else if (attTag === TAG_PENDING) {
        const uri = new Reader(payload).varbytes()
        pending.push(new TextDecoder().decode(uri))
      }
      // else: unknown attestation (e.g. Litecoin/Ethereum) -> skip;
      // payload already consumed via varbytes. Safe to ignore.
      return
    }
    let next: Uint8Array
    if (tag === OP_SHA256) {
      next = sha256(msg)
    } else if (tag === OP_APPEND) {
      next = concatBytes(msg, r.varbytes())
    } else if (tag === OP_PREPEND) {
      next = concatBytes(r.varbytes(), msg)
    } else {
      // Unknown opcode: fail-closed. Continuing would mis-compute the
      // message and could validate a hostile/malformed proof.
      throw new Error(`ots: unknown opcode 0x${tag.toString(16)}`)
    }
    walk(next)
  }

  const walk = (msg: Uint8Array): void => {
    let tag = r.u8()
    while (tag === FORK) {
      doNode(r.u8(), msg)
      tag = r.u8()
    }
    doNode(tag, msg)
  }

  walk(leaf)

  if (r.remaining !== 0) {
    throw new Error(`ots: ${r.remaining} trailing bytes (malformed)`)
  }
  return { fileHashOpSupported: true, leaf, bitcoin, pending }
}
