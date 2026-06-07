// Proves the fixed 49-byte metadata record contract (pillar3 §4-§5)
// the C++ read-splice depends on. Deterministic, no substrate needed.
//   npm test
//
// 3-state encoding:
//   byte 0 = pending-calendar (backward-compat with legacy 'pending')
//   byte 1 = complete
//   byte 2 = pending-storemiss (INVISIBLE to splice)

import { packEntry, unpackEntry, refIdKey, RECORD_SIZE } from '../src/sideIndexCodec'
import { SideIndexEntry } from '../src/sideIndex'

let fail = 0
const ok = (c: boolean, m: string) => {
  if (!c) { fail++; console.error('  ✗ ' + m) } else console.error('  ✓ ' + m)
}

const K31 = '0f415209be3655f8e6f2256cd20384f045f4e0818649813e41a5c9bb218dce77'

const complete: SideIndexEntry = {
  version: 7, state: 'complete', minHeight: 949494,
  verifiedAtUnix: 1778839734, bestK31045Id: K31,
}
const pendingCalendar: SideIndexEntry = {
  version: 1, state: 'pending-calendar', minHeight: 0,
  verifiedAtUnix: 1700000000, bestK31045Id: 'a'.repeat(64),
}
const pendingStoremiss: SideIndexEntry = {
  version: 3, state: 'pending-storemiss', minHeight: 950500,
  verifiedAtUnix: 1778900000, bestK31045Id: 'b'.repeat(64),
}

ok(RECORD_SIZE === 49, 'RECORD_SIZE = 49 (4+1+4+8+32)')

for (const [name, e] of [
  ['complete', complete],
  ['pending-calendar', pendingCalendar],
  ['pending-storemiss', pendingStoremiss],
] as const) {
  const b = packEntry(e)
  ok(b.length === 49, `${name}: packed length is exactly 49`)
  const r = unpackEntry(b)
  ok(
    r.version === e.version && r.state === e.state && r.minHeight === e.minHeight &&
      r.verifiedAtUnix === e.verifiedAtUnix && r.bestK31045Id === e.bestK31045Id,
    `${name}: round-trips exactly`,
  )
}

// exact LE byte layout
const buf = packEntry(complete)
const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength)
ok(dv.getUint32(0, true) === 7, 'version @0 u32 LE')
ok(dv.getUint8(4) === 1, 'state @4 u8 = 1 (complete)')
ok(packEntry(pendingCalendar)[4] === 0, 'state @4 = 0 (pending-calendar; legacy byte for "pending")')
ok(packEntry(pendingStoremiss)[4] === 2, 'state @4 = 2 (pending-storemiss; new)')
ok(dv.getUint32(5, true) === 949494, 'minHeight @5 u32 LE')
ok(Number(dv.getBigUint64(9, true)) === 1778839734, 'verifiedAt @9 u64 LE')
ok(
  Buffer.from(buf.subarray(17, 49)).toString('hex') === K31,
  'bestK31045Id @17 = raw 32 bytes of the 31045 event id (NO proof bytes)',
)

// Backward-compat: an on-disk record written by the OLD plugin used
// byte=0 ('pending'). The NEW unpackEntry MUST read that as
// 'pending-calendar' (semantically identical — under the old code,
// 'pending' was only ever written for calendar-pending events).
{
  const legacy = new Uint8Array(49)
  const ldv = new DataView(legacy.buffer)
  ldv.setUint32(0, 1, true)           // version=1
  ldv.setUint8(4, 0)                   // legacy 'pending' byte
  ldv.setUint32(5, 0, true)           // minHeight=0
  ldv.setBigUint64(9, BigInt(1700000000), true)
  // bestK31045Id = 32 bytes of 0xaa
  for (let i = 17; i < 49; i++) legacy[i] = 0xaa
  const r = unpackEntry(legacy)
  ok(r.state === 'pending-calendar' && r.minHeight === 0 && r.version === 1 &&
       r.bestK31045Id === 'a'.repeat(64),
     'backward-compat: legacy byte=0 reads as pending-calendar')
}

// Defensive: unknown state byte → throw (codec contract violation).
{
  const bad = new Uint8Array(49)
  bad[4] = 99
  let threw = false
  try { unpackEntry(bad) } catch (e: any) {
    threw = /unknown state byte 99/.test(String(e?.message ?? e))
  }
  ok(threw, 'unknown state byte → throws')
}

// key derivation + guards
const k = refIdKey(K31)
ok(k.length === 32 && k[0] === 0x0f && k[31] === 0x77, 'refIdKey → raw 32 bytes')
let threw = false
try { refIdKey('nothex') } catch { threw = true }
ok(threw, 'refIdKey rejects non-64-hex')
threw = false
try { unpackEntry(new Uint8Array(48)) } catch { threw = true }
ok(threw, 'unpack rejects wrong-size buffer (not 49)')
threw = false
try { packEntry({ ...complete, bestK31045Id: 'short' }) } catch { threw = true }
ok(threw, 'packEntry rejects bad bestK31045Id')

console.error(fail === 0 ? '\nCODEC CONTRACT OK' : `\n${fail} FAILURE(S)`)
process.exit(fail === 0 ? 0 : 1)
