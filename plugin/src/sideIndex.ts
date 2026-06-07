// The side-index: a TINY, metadata-only handoff from the Node plugin
// (writer) to the patched strfry C++ (reader). One fixed ~49-byte
// record per reference event id — it records the plugin's *verified
// winner* decision; it does NOT store the proof (the 31045 already
// lives once in strfry's own DB; the C++ splice fetches it from there
// by `bestK31045Id` and assembles the `,"ots":{…}` itself).
//
// Substrate = sharded plain files (see fileSideIndex.ts): no embedded
// DB engine ⇒ no lmdb-js↔system-liblmdb version mismatch, host-
// independent. Contract: sideIndexCodec.ts / pillar3 §4-§5.

// 3-state side-index:
//   - 'complete'         — verified VALID against local headers.
//   - 'pending-calendar' — proof has calendar-pending attestations and
//                          NO BTC attestation yet (was previously
//                          encoded as 'pending'; byte=0 preserved).
//   - 'pending-storemiss' — proof has a BTC attestation but the local
//                          header store can't yet verify it (height
//                          above local tip). Held; re-verified by the
//                          hourly reindex job. INVISIBLE to the C++
//                          splice (safety property §3.2).
export type OtsState = 'complete' | 'pending-calendar' | 'pending-storemiss'

export interface SideIndexEntry {
  /** monotone counter, ++ on every accepted upgrade */
  version: number
  state: OtsState
  /** Re-verification trigger height for the advance/reindex loop.
   *  - complete: bitcoinHeight of the winning attestation.
   *  - pending-calendar: 0 (nothing for the store to "miss").
   *  - pending-storemiss: min(too-recent-attestation-heights) — the
   *    lowest height at which new verifier information will arrive
   *    as tail-sync advances. NOT min(all heights), because a proof
   *    becomes re-verifiable as soon as ANY one of its above-tip
   *    attestations comes into range. */
  minHeight: number
  verifiedAtUnix: number
  /** event id (hex) of the winning kind-31045 — the C++ side fetches
   *  THIS event from strfry's own DB to get the proof bytes. */
  bestK31045Id: string
}

export interface SideIndex {
  get(refIdHex: string): Promise<SideIndexEntry | null>
  put(refIdHex: string, e: SideIndexEntry): Promise<void>
  /** REMOVE the side-index entry for refIdHex. No-op if absent. Used
   *  by the reindex job when a pending-storemiss entry is conclusively
   *  refuted by re-verification (verdict=INVALID with matching
   *  bestK31045Id). */
  delete(refIdHex: string): Promise<void>
}

export class InMemorySideIndex implements SideIndex {
  private m = new Map<string, SideIndexEntry>()
  async get(k: string) {
    return this.m.get(k) ?? null
  }
  async put(k: string, e: SideIndexEntry) {
    this.m.set(k, { ...e })
  }
  async delete(k: string) {
    this.m.delete(k)
  }
}
