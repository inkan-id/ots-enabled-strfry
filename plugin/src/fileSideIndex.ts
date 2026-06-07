// File-backed SideIndex (replaces the broken shared-LMDB substrate).
// No embedded DB engine on either side ⇒ no lmdb-js↔system-liblmdb
// version mismatch, host-independent. Each entry is the fixed 49-byte
// metadata record (sideIndexCodec) at a git-objects-style sharded path:
//
//   <OTS_INDEX_DIR>/<id[0:2]>/<id>.bin     (id = lowercase hex ref id)
//
// Writes are atomic (write tmp + rename) so a concurrent C++ reader
// sees all-or-nothing. The C++ splice does the same path computation
// and reads 49 bytes (pillar3_cpp_splice_spec).

import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { SideIndex, SideIndexEntry } from './sideIndex'
import { packEntry, unpackEntry } from './sideIndexCodec'

const HEX64 = /^[0-9a-f]{64}$/

export function entryPath(dir: string, refIdHex: string): string {
  const id = refIdHex.toLowerCase()
  if (!HEX64.test(id)) throw new Error(`refId: need 64 hex, got ${refIdHex}`)
  return join(dir, id.slice(0, 2), id + '.bin')
}

export class FileSideIndex implements SideIndex {
  constructor(private dir: string) {
    if (!dir) throw new Error('FileSideIndex: dir required (set OTS_INDEX_DIR)')
  }

  async get(refIdHex: string): Promise<SideIndexEntry | null> {
    try {
      const buf = await readFile(entryPath(this.dir, refIdHex))
      return unpackEntry(new Uint8Array(buf))
    } catch (e) {
      if ((e as NodeJS.ErrnoException)?.code === 'ENOENT') return null
      throw e
    }
  }

  async put(refIdHex: string, e: SideIndexEntry): Promise<void> {
    const path = entryPath(this.dir, refIdHex)
    const shard = join(this.dir, refIdHex.toLowerCase().slice(0, 2))
    await mkdir(shard, { recursive: true })
    const tmp = `${path}.tmp.${process.pid}.${Date.now()}`
    await writeFile(tmp, packEntry(e))
    await rename(tmp, path) // atomic publish
  }

  async delete(refIdHex: string): Promise<void> {
    try {
      await unlink(entryPath(this.dir, refIdHex))
    } catch (e) {
      if ((e as NodeJS.ErrnoException)?.code === 'ENOENT') return
      throw e
    }
  }
}
