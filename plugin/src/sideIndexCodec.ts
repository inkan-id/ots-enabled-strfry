// Fixed 49-byte LITTLE-ENDIAN side-index record (metadata only — no
// proof). Shared contract with the C++ read-splice
// (pillar3_cpp_splice_spec / pillar3_plugin_spec §4-§5):
//
//   key   = raw 32-byte reference event id  (= hexDecode(d-tag))
//   value = 49 bytes, LE:
//     off 0  u32  version
//     off 4  u8   state           (0 = pending-calendar [legacy 'pending'],
//                                   1 = complete,
//                                   2 = pending-storemiss [INVISIBLE to splice])
//     off 5  u32  minHeight       (0 when pending-calendar; bitcoinHeight
//                                   when complete; smallest-too-recent
//                                   height when pending-storemiss)
//     off 9  u64  verifiedAtUnix
//     off 17 u8[32] bestK31045Id  (RAW 32-byte event id of the winning
//                                   31045 — C++ fetches THAT event from
//                                   strfry's own DB for the proof)
//
// No variable-length field ⇒ every record is exactly 49 bytes. Pure +
// unit-tested so the contract is provable without any substrate.
//
// Backward compat: existing on-disk records use byte=0 (was 'pending';
// all such records were calendar-pending under the old code, so the
// rename to 'pending-calendar' preserves meaning bit-for-bit).
// Byte=2 is new and was previously unused.
//
// IMPORTANT (deploy invariant, see 9):
// the C++ splice MUST be updated to early-return std::nullopt for state=2
// before any new plugin starts WRITING state=2 records. Atomic stop→
// swap-both→start is the deploy procedure; reload/hot-swap is unsafe.

import type { SideIndexEntry, OtsState } from './sideIndex'

export const RECORD_SIZE = 49 // 4+1+4+8+32

const HEX64 = /^[0-9a-f]{64}$/

function hex32(hexId: string, what: string): Uint8Array {
  const h = hexId.toLowerCase()
  if (!HEX64.test(h)) throw new Error(`${what}: need 64 hex, got ${hexId}`)
  const out = new Uint8Array(32)
  for (let i = 0; i < 32; i++) out[i] = parseInt(h.substr(i * 2, 2), 16)
  return out
}
function toHex(b: Uint8Array): string {
  let s = ''
  for (let i = 0; i < b.length; i++) s += b[i].toString(16).padStart(2, '0')
  return s
}

function stateToByte(s: OtsState): number {
  switch (s) {
    case 'pending-calendar': return 0 // backward-compat: legacy 'pending' was always calendar-pending
    case 'complete': return 1
    case 'pending-storemiss': return 2
  }
}

function byteToState(b: number): OtsState {
  switch (b) {
    case 0: return 'pending-calendar' // backward-compat: legacy on-disk 'pending' records
    case 1: return 'complete'
    case 2: return 'pending-storemiss'
    default:
      // Defensive: unknown byte ⇒ codec contract violation. The C++
      // reader independently treats unknown state defensively (its
      // splice falls through to fail-open via the splice guard).
      throw new Error(`side-index: unknown state byte ${b}`)
  }
}

export function packEntry(e: SideIndexEntry): Uint8Array {
  const out = new Uint8Array(RECORD_SIZE)
  const dv = new DataView(out.buffer)
  dv.setUint32(0, e.version >>> 0, true)
  dv.setUint8(4, stateToByte(e.state))
  dv.setUint32(5, e.minHeight >>> 0, true)
  dv.setBigUint64(9, BigInt(e.verifiedAtUnix), true)
  out.set(hex32(e.bestK31045Id, 'bestK31045Id'), 17)
  return out
}

export function unpackEntry(buf: Uint8Array): SideIndexEntry {
  if (buf.length !== RECORD_SIZE) {
    throw new Error(`side-index record must be ${RECORD_SIZE} bytes, got ${buf.length}`)
  }
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength)
  const version = dv.getUint32(0, true)
  const state: OtsState = byteToState(dv.getUint8(4))
  const minHeight = dv.getUint32(5, true)
  const verifiedAtUnix = Number(dv.getBigUint64(9, true))
  const bestK31045Id = toHex(buf.subarray(17, 49))
  return { version, state, minHeight, verifiedAtUnix, bestK31045Id }
}

/** raw 32-byte key from the lowercase-hex reference id (the d-tag). */
export function refIdKey(refIdHex: string): Uint8Array {
  return hex32(refIdHex, 'refId')
}
