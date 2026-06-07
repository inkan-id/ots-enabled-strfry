// FileSideIndex substrate round-trip.
// Proves get/put, the sharded path layout the C++ side recomputes, the
// fixed 49-byte on-disk record, atomic overwrite, ENOENT→null.
//   npm test

import { mkdtempSync, existsSync, statSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { FileSideIndex, entryPath } from '../src/fileSideIndex'
import { unpackEntry } from '../src/sideIndexCodec'
import { SideIndexEntry } from '../src/sideIndex'

let fail = 0
const ok = (c: boolean, m: string) => { if (!c) { fail++; console.error('  ✗ ' + m) } else console.error('  ✓ ' + m) }

const D = '0f415209be3655f8e6f2256cd20384f045f4e0818649813e41a5c9bb218dce77'

async function run() {
  const dir = mkdtempSync(join(tmpdir(), 'ots-fidx-'))
  const idx = new FileSideIndex(dir)

  ok((await idx.get(D)) === null, 'missing → null (ENOENT)')

  const e1: SideIndexEntry = { version: 1, state: 'complete', minHeight: 949494, verifiedAtUnix: 1778839734, bestK31045Id: 'a'.repeat(64) }
  await idx.put(D, e1)

  const p = entryPath(dir, D)
  ok(p === join(dir, '0f', D + '.bin'), `sharded path = <dir>/0f/<id>.bin`)
  ok(existsSync(p) && statSync(p).size === 49, 'on-disk record is exactly 49 bytes')

  const g1 = await idx.get(D)
  ok(!!g1 && g1.version === 1 && g1.state === 'complete' && g1.minHeight === 949494 &&
     g1.verifiedAtUnix === 1778839734 && g1.bestK31045Id === 'a'.repeat(64),
     'put → get round-trips exactly')

  // raw bytes decode (what the C++ side will read)
  const raw = new Uint8Array(readFileSync(p))
  ok(unpackEntry(raw).bestK31045Id === 'a'.repeat(64), 'raw on-disk bytes decode to the codec contract')

  // monotone upgrade overwrite (atomic)
  await idx.put(D, { version: 2, state: 'complete', minHeight: 919300, verifiedAtUnix: 1778900000, bestK31045Id: 'b'.repeat(64) })
  const g2 = await idx.get(D)
  ok(g2?.version === 2 && g2?.minHeight === 919300 && g2?.bestK31045Id === 'b'.repeat(64), 'overwrite (upgrade) persists')
  ok(statSync(p).size === 49, 'still exactly 49 bytes after overwrite')

  let threw = false
  try { await idx.get('bad') } catch { threw = true }
  ok(threw, 'bad ref id rejected')

  // delete() — happy path
  await idx.delete(D)
  ok((await idx.get(D)) === null, 'after delete(): get returns null')
  ok(!existsSync(p), 'after delete(): on-disk file is gone')

  // delete() — absent (ENOENT) → no-op, no throw
  let deleteThrew = false
  try { await idx.delete('f'.repeat(64)) } catch { deleteThrew = true }
  ok(!deleteThrew, 'delete() on missing entry is a no-op (ENOENT swallowed)')

  // delete() — bad ref id (still validated by entryPath)
  let badIdThrew = false
  try { await idx.delete('bad') } catch { badIdThrew = true }
  ok(badIdThrew, 'delete() rejects bad ref id (validated by entryPath)')

  // pending-storemiss round-trip (state=2 stored to disk and read back)
  const D2 = '1'.repeat(64)
  await idx.put(D2, { version: 1, state: 'pending-storemiss', minHeight: 950500, verifiedAtUnix: 1778900000, bestK31045Id: 'c'.repeat(64) })
  const g3 = await idx.get(D2)
  ok(g3?.state === 'pending-storemiss' && g3?.minHeight === 950500,
     'pending-storemiss round-trips to disk and back')
  // raw on-disk byte 4 = 2 (the C++ splice's safety guard targets this)
  const rawD2 = readFileSync(entryPath(dir, D2))
  ok(rawD2[4] === 2, 'pending-storemiss: state byte on disk = 2 (visible to C++ splice for early return)')

  console.error(fail === 0 ? '\nFILE SIDE-INDEX OK' : `\n${fail} FAILURE(S)`)
  process.exit(fail === 0 ? 0 : 1)
}
run().catch((e) => { console.error('ERR', e); process.exit(1) })
