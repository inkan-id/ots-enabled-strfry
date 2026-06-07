// End-to-end smoke for the pending-storemiss → complete transition.
// Stages:
//   t=0 : event arrives, header-store tip < attestation height
//         → plugin accepts as pending-storemiss
//   t=1 : header store advances (simulating advance-window.timer firing)
//         → reindex re-feeds the event; verifier now returns VALID
//         → plugin upgrades the side-index entry to complete
//   t=2 : a NEW event with the same d-tag but INVALID attestation arrives
//         → side-index entry remains complete (the INVALID is for a
//           different bestK31045Id; complete is not removable by reindex)
//
// AND the REMOVE path (separate scenario):
//   t=0 : event accepted as pending-storemiss
//   t=1 : reindex re-feeds the SAME id; this time the proof verifies
//         as INVALID (e.g. forged) → side-index entry REMOVED.
//
// All without a real header store, real proofs, strfry, or file side index -
// verifier is fully mocked. Run with:
//   npm test

import { handleLine, Deps } from '../src/core'
import { InMemorySideIndex } from '../src/sideIndex'
import type { OtsVerifyResult } from '../ots-core/verifier'

let fail = 0
const ok = (c: boolean, m: string) => {
  if (!c) { fail++; console.error('  ✗ ' + m) } else console.error('  ✓ ' + m)
}

const D = '0'.repeat(64)
const ID = '1'.repeat(64)
const ID_OTHER = '2'.repeat(64)
const S = '3'.repeat(128)

function line(content: string, id = ID) {
  return JSON.stringify({
    type: 'new',
    event: { id, kind: 31045, tags: [['d', D], ['s', S]], content },
  })
}

// A stateful mock verifier whose verdict depends on a "world clock" we
// can tick forward to simulate the header store catching up.
function makeMockVerifier(world: { tip: number; forgedIds: Set<string> }) {
  return async (i: {
    referenceEventId: string
    referenceEventSig: string
    otsBase64: string
  }): Promise<OtsVerifyResult> => {
    // event id is encoded in otsBase64 for routing the per-id verdict.
    // The smoke test passes the anchor height as the content prefix.
    // Format: "ANCHOR:<height>:<eventId>"
    const m = i.otsBase64.match(/^ANCHOR:(\d+):([0-9a-f]{64})$/)
    if (!m) throw new Error(`smoke mock got unexpected content: ${i.otsBase64}`)
    const anchor = parseInt(m[1], 10)
    const eventId = m[2]
    // Forged events are always INVALID once verifiable.
    if (world.forgedIds.has(eventId)) {
      if (anchor > world.tip) {
        // Headers can't see it yet — store-miss. Hold.
        return {
          verdict: 'UNVERIFIABLE', reason: 'forged but store too short',
          attestationHeights: [anchor], localTip: world.tip, localFloor: 921538,
        }
      }
      return {
        verdict: 'INVALID', reason: 'forged merkle mismatch',
        bitcoinHeight: anchor,
        attestationHeights: [anchor], localTip: world.tip, localFloor: 921538,
      }
    }
    // Honest event: VALID if headers reach anchor; otherwise pending-storemiss.
    if (anchor > world.tip) {
      return {
        verdict: 'UNVERIFIABLE', reason: 'store-miss too-recent',
        attestationHeights: [anchor], localTip: world.tip, localFloor: 921538,
      }
    }
    return {
      verdict: 'VALID', reason: 'verified',
      bitcoinHeight: anchor,
      attestationHeights: [anchor], localTip: world.tip, localFloor: 921538,
    }
  }
}

async function scenarioRecovery() {
  console.error('--- scenario 1: pending-storemiss → complete on advance ---')
  const index = new InMemorySideIndex()
  const world = { tip: 950000, forgedIds: new Set<string>() }
  const deps: Deps = { verify: makeMockVerifier(world), index, now: () => 1700000000 }

  // t=0: event with anchor at 950500, tip=950000 → pending-storemiss
  let r = await handleLine(line(`ANCHOR:950500:${ID}`), deps)
  let e = await index.get(D)
  ok(r.action === 'accept' && e?.state === 'pending-storemiss' && e?.minHeight === 950500 &&
       e?.bestK31045Id === ID,
     '1. accepted as pending-storemiss with minHeight=950500')

  // t=1: advance window fires; tip ticks past 950500
  world.tip = 950600

  // Reindex re-feeds the same event; verifier now VALID
  r = await handleLine(line(`ANCHOR:950500:${ID}`), deps)
  e = await index.get(D)
  ok(r.action === 'accept' && e?.state === 'complete' && e?.minHeight === 950500 &&
       e?.version === 2 && e?.bestK31045Id === ID,
     '2. reindex pass upgrades pending-storemiss → complete')

  // t=2: someone publishes a forged event with the same d-tag but a different id
  //      with an in-range anchor → verifier says INVALID. Because the prev entry
  //      is now `complete` (with id=A), the REMOVE rule does NOT fire (it's gated
  //      on prev.state==='pending-storemiss').
  world.forgedIds.add(ID_OTHER)
  r = await handleLine(line(`ANCHOR:950100:${ID_OTHER}`, ID_OTHER), deps)
  e = await index.get(D)
  ok(r.action === 'reject' && !/removed/.test(r.msg || ''),
     '3. forged INVALID arriving while prev=complete → reject, NO REMOVE')
  ok(e?.state === 'complete' && e?.bestK31045Id === ID,
     '3b. complete entry preserved (different id; REMOVE gate is bestK31045Id-matching)')
}

async function scenarioRemove() {
  console.error('--- scenario 2: pending-storemiss → REMOVE on conclusive INVALID ---')
  const index = new InMemorySideIndex()
  const D2 = 'a'.repeat(64)
  const ID_FORGED = 'b'.repeat(64)
  const world = { tip: 950000, forgedIds: new Set<string>([ID_FORGED]) }
  const deps: Deps = { verify: makeMockVerifier(world), index, now: () => 1700000000 }

  function fLine(content: string, id = ID_FORGED) {
    return JSON.stringify({
      type: 'new',
      event: { id, kind: 31045, tags: [['d', D2], ['s', S]], content },
    })
  }

  // t=0: forged event arrives, anchor too recent → accepted as pending-storemiss
  // (the verifier can't tell yet because the in-range merkle check is impossible)
  let r = await handleLine(fLine(`ANCHOR:950500:${ID_FORGED}`), deps)
  let e = await index.get(D2)
  ok(r.action === 'accept' && e?.state === 'pending-storemiss' && e?.bestK31045Id === ID_FORGED,
     '4. forged-future event accepted as pending-storemiss (verifier can\'t yet refute it)')

  // t=1: headers advance past anchor; reindex re-feeds; now INVALID with matching id
  world.tip = 950600
  r = await handleLine(fLine(`ANCHOR:950500:${ID_FORGED}`), deps)
  ok(r.action === 'reject' && /pending-storemiss entry removed/.test(r.msg || ''),
     '5. reindex re-feed of forged id → INVALID + REMOVE message')
  ok((await index.get(D2)) === null, '5b. side-index entry REMOVED (no longer visible to splice)')
}

async function scenarioConcurrentDifferentId() {
  console.error('--- scenario 3: REMOVE safety — non-matching id MUST NOT remove ---')
  const index = new InMemorySideIndex()
  const D3 = 'c'.repeat(64)
  const ID_GOOD = 'd'.repeat(64)
  const ID_BAD = 'e'.repeat(64)
  const world = { tip: 950000, forgedIds: new Set<string>([ID_BAD]) }
  const deps: Deps = { verify: makeMockVerifier(world), index, now: () => 1700000000 }

  function l(content: string, id: string) {
    return JSON.stringify({
      type: 'new',
      event: { id, kind: 31045, tags: [['d', D3], ['s', S]], content },
    })
  }

  // Good event accepted as pending-storemiss with id=GOOD
  let r = await handleLine(l(`ANCHOR:950500:${ID_GOOD}`, ID_GOOD), deps)
  ok(r.action === 'accept' && (await index.get(D3))?.bestK31045Id === ID_GOOD,
     '6. seeded pending-storemiss with id=GOOD')

  // Adversary publishes a bad event for the SAME d-tag, anchor in-range so it's
  // immediately classifiable as INVALID. Per REMOVE safety: it does NOT match
  // bestK31045Id, so the entry MUST NOT be removed.
  r = await handleLine(l(`ANCHOR:950000:${ID_BAD}`, ID_BAD), deps)
  ok(r.action === 'reject' && !/removed/.test(r.msg || ''),
     '7. adversary INVALID (different id) → reject, NO removal')
  ok((await index.get(D3))?.bestK31045Id === ID_GOOD,
     '7b. legitimate pending-storemiss preserved across adversarial INVALID')

  // Adversary's INVALID with TOO-RECENT anchor (so verifier classifies as
  // UNVERIFIABLE store-miss) — also shouldn't displace the existing entry
  // (storemiss + storemiss = no-churn, first-wins).
  r = await handleLine(l(`ANCHOR:951000:${ID_BAD}`, ID_BAD), deps)
  ok(r.action === 'reject', '8. adversary pending-storemiss attempt → reject (no churn)')
  ok((await index.get(D3))?.bestK31045Id === ID_GOOD,
     '8b. legitimate pending-storemiss still preserved')
}

async function run() {
  await scenarioRecovery()
  await scenarioRemove()
  await scenarioConcurrentDifferentId()
  console.error(fail === 0 ? '\nSMOKE OK' : `\n${fail} FAILURE(S)`)
  process.exit(fail === 0 ? 0 : 1)
}
run().catch((e) => { console.error('ERR', e); process.exit(1) })
