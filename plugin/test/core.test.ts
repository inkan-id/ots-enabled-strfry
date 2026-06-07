// Standalone orchestration test for the decision pipeline (no vitest,
// no real store/proofs/file side index; verify is mocked). Run with:
//   npm test
// Asserts: kind fast-path, fail-closed/robustness, monotone-best (3-state
// truth table), id-echo, pending sub-classification (calendar vs
// storemiss), REMOVE-on-INVALID guard, minHeight semantics.

import { handleLine, Deps } from '../src/core'
import { InMemorySideIndex } from '../src/sideIndex'
import type { OtsVerifyResult } from '../ots-core/verifier'

let failures = 0
function ok(cond: boolean, msg: string) {
  if (!cond) {
    failures++
    console.error('  ✗ FAIL: ' + msg)
  } else {
    console.error('  ✓ ' + msg)
  }
}

const ID = 'e'.repeat(64)
const D = 'a'.repeat(64)
const S = 'b'.repeat(128)

function line(kind: number, content: string, opts: Partial<{ d: string; s: string; id: string; tags: string[][] }> = {}) {
  const tags = opts.tags ?? [
    ['d', opts.d ?? D],
    ['s', opts.s ?? S],
  ]
  return JSON.stringify({
    type: 'new',
    event: { id: opts.id ?? ID, kind, tags, content },
  })
}

// Mock verifier: the synthetic `content` encodes the desired verdict.
//   VALID:<h>                    → VALID at bitcoinHeight=h
//   PENDING                      → UNVERIFIABLE, pendingCalendars=[…], no BTC heights (calendar-only)
//   STOREMISS:<h>[,<h>…]@<tip>   → UNVERIFIABLE with given attestationHeights vs given localTip
//   STOREMISS_MIXED:<calOnly>@<tip>:<h>[,<h>…]
//                                → UNVERIFIABLE with both pendingCalendars and BTC heights vs tip
//   STOREMISS_OLD@<tip>:<h>[,<h>…]
//                                → UNVERIFIABLE with BTC heights all below tip (no too-recent)
//   UNVERIF                      → UNVERIFIABLE with no signals (unsupported / store transient gap)
//   THROW                        → throws
//   anything else                → INVALID
const mockVerify = async (i: {
  referenceEventId: string
  referenceEventSig: string
  otsBase64: string
}): Promise<OtsVerifyResult> => {
  const c = i.otsBase64
  if (c === 'THROW') throw new Error('boom')
  if (c.startsWith('VALID:')) {
    return { verdict: 'VALID', reason: 'ok', bitcoinHeight: parseInt(c.slice(6), 10) }
  }
  if (c === 'PENDING') {
    return { verdict: 'UNVERIFIABLE', reason: 'calendar-pending', pendingCalendars: ['https://a.calendar'] }
  }
  let m: RegExpMatchArray | null
  if ((m = c.match(/^STOREMISS:([\d,]+)@(\d+)$/))) {
    const heights = m[1].split(',').map((x) => parseInt(x, 10))
    const tip = parseInt(m[2], 10)
    return { verdict: 'UNVERIFIABLE', reason: 'store-miss', attestationHeights: heights, localTip: tip, localFloor: 921538 }
  }
  if ((m = c.match(/^STOREMISS_MIXED:(\d+)@(\d+):([\d,]+)$/))) {
    // _ = unused (kept in the regex so callers can flag "this is the mixed shape")
    const tip = parseInt(m[2], 10)
    const heights = m[3].split(',').map((x) => parseInt(x, 10))
    return {
      verdict: 'UNVERIFIABLE', reason: 'mixed',
      pendingCalendars: ['https://a.calendar'],
      attestationHeights: heights, localTip: tip, localFloor: 921538,
    }
  }
  if ((m = c.match(/^STOREMISS_OLD@(\d+):([\d,]+)$/))) {
    const tip = parseInt(m[1], 10)
    const heights = m[2].split(',').map((x) => parseInt(x, 10))
    return { verdict: 'UNVERIFIABLE', reason: 'anchor too old', attestationHeights: heights, localTip: tip, localFloor: 921538 }
  }
  if (c === 'UNVERIF') return { verdict: 'UNVERIFIABLE', reason: 'store miss' }
  return { verdict: 'INVALID', reason: 'forged' }
}

async function run() {
  // PRE-EXISTING (preserved) BEHAVIOR — same as before, except 'pending' → 'pending-calendar'.
  {
    const index = new InMemorySideIndex()
    const deps: Deps = { verify: mockVerify, index, now: () => 1700000000 }

    // 1. non-31045 fast-path → accept (even with junk content), id echoed
    let r = await handleLine(line(1, '"id":"injected" not-json-ish'), deps)
    ok(r.action === 'accept' && r.id === ID, '1. kind!=31045 → accept, id echoed')

    // 2. malformed request line → reject, id ""
    r = await handleLine('{ not json', deps)
    ok(r.action === 'reject' && r.id === '', '2. bad JSON → reject id=""')

    // 3. 31045 missing d/s → reject
    r = await handleLine(line(31045, 'VALID:949494', { tags: [['x', '1']] }), deps)
    ok(r.action === 'reject' && /d \(ref id\)/.test(r.msg || ''), '3. 31045 missing d → reject')

    // 4. first VALID @949494, no prior → accept + indexed complete
    r = await handleLine(line(31045, 'VALID:949494'), deps)
    let e = await index.get(D)
    ok(
      r.action === 'accept' && r.id === ID && e?.state === 'complete' && e?.minHeight === 949494 && e?.version === 1 &&
        e?.bestK31045Id === ID,
      '4. first VALID → accept, indexed complete h=949494 v=1, points at the 31045 id',
    )

    // 5. better (lower height) → accept, version++
    r = await handleLine(line(31045, 'VALID:919300'), deps)
    e = await index.get(D)
    ok(r.action === 'accept' && e?.minHeight === 919300 && e?.version === 2, '5. lower height → accept (better), v=2')

    // 6. worse (higher height) → reject, index unchanged
    r = await handleLine(line(31045, 'VALID:949500'), deps)
    e = await index.get(D)
    ok(r.action === 'reject' && e?.minHeight === 919300 && e?.version === 2, '6. higher height → reject (not better)')

    // 7. complete → pending-calendar downgrade attempt → reject
    r = await handleLine(line(31045, 'PENDING'), deps)
    e = await index.get(D)
    ok(r.action === 'reject' && e?.state === 'complete', '7. pending-calendar vs stored complete → reject (no downgrade)')

    // 8. fresh ref id, pending-calendar (no BTC), no prior → accept + indexed pending-calendar
    const D2 = 'c'.repeat(64)
    r = await handleLine(line(31045, 'PENDING', { d: D2 }), deps)
    e = await index.get(D2)
    ok(r.action === 'accept' && e?.state === 'pending-calendar' && e?.minHeight === 0,
       '8. no-prior pending-calendar → accept, indexed pending-calendar')

    // 9. INVALID with no prior → reject, no side-index touched
    const D9 = 'd'.repeat(64)
    r = await handleLine(line(31045, 'INVALID', { d: D9 }), deps)
    ok(r.action === 'reject' && /invalid/.test(r.msg || ''), '9. INVALID verdict (no prior) → reject')
    ok((await index.get(D9)) === null, '9b. INVALID no-prior → side-index unchanged')

    // 10. UNVERIFIABLE non-pending (no signals) → reject, no side-index touched
    const D10 = 'f'.repeat(64)
    r = await handleLine(line(31045, 'UNVERIF', { d: D10 }), deps)
    ok(r.action === 'reject' && /unverifiable/.test(r.msg || ''), '10. UNVERIFIABLE no signals → reject')

    // 11. verify throws → fail-closed reject, id echoed, loop survives
    r = await handleLine(line(31045, 'THROW', { d: '1'.repeat(64) }), deps)
    ok(r.action === 'reject' && r.id === ID && /internal error/.test(r.msg || ''),
       '11. verify throws → fail-closed reject (loop survives)')
    r = await handleLine(line(1, 'still alive'), deps)
    ok(r.action === 'accept', '11b. loop still works after a throw')
  }

  // NEW: pending-storemiss classification.
  {
    const index = new InMemorySideIndex()
    const deps: Deps = { verify: mockVerify, index, now: () => 1700000000 }
    const DS = '2'.repeat(64)

    // STOREMISS at h=950500 vs tip=950000 → all too-recent → pending-storemiss
    let r = await handleLine(line(31045, 'STOREMISS:950500@950000', { d: DS }), deps)
    let e = await index.get(DS)
    ok(r.action === 'accept' && e?.state === 'pending-storemiss' && e?.minHeight === 950500,
       '12. too-recent attestation → accept, indexed pending-storemiss, minHeight = smallest too-recent (950500)')

    // STOREMISS with mixed in-range + too-recent: verifier would return INVALID if in-range
    // bytes don't match, so this codepath (UNVERIFIABLE w/ in-range) shouldn't occur in practice.
    // Test the mixed too-recent + too-recent case: heights [950100, 950500] vs tip=950000.
    const DS2 = '3'.repeat(64)
    r = await handleLine(line(31045, 'STOREMISS:950100,950500@950000', { d: DS2 }), deps)
    e = await index.get(DS2)
    ok(r.action === 'accept' && e?.state === 'pending-storemiss' && e?.minHeight === 950100,
       '13. multiple too-recent → minHeight = smallest too-recent (950100)')

    // STOREMISS_MIXED: BOTH calendar-pending AND BTC too-recent → pending-storemiss
    // (per §5.1 plan: any BTC height present wins over calendar-pending)
    const DS3 = '4'.repeat(64)
    r = await handleLine(line(31045, 'STOREMISS_MIXED:1@950000:950500', { d: DS3 }), deps)
    e = await index.get(DS3)
    ok(r.action === 'accept' && e?.state === 'pending-storemiss' && e?.minHeight === 950500,
       '14. mixed BTC + pendingCalendars + too-recent → pending-storemiss (NOT pending-calendar)')

    // STOREMISS_OLD: heights all below floor → no recovery → reject
    const DS4 = '5'.repeat(64)
    r = await handleLine(line(31045, 'STOREMISS_OLD@950000:900000,910000', { d: DS4 }), deps)
    ok(r.action === 'reject' && /unverifiable/.test(r.msg || ''), '15. all heights too-old (no too-recent) → reject (unrecoverable)')
    ok((await index.get(DS4)) === null, '15b. unrecoverable → no side-index entry')
  }

  // NEW: 3-state truth table (upgrade/downgrade matrix).
  {
    const index = new InMemorySideIndex()
    const deps: Deps = { verify: mockVerify, index, now: () => 1700000000 }
    const DT = '6'.repeat(64)

    // Seed pending-storemiss, then attempt upgrades + downgrade.
    let r = await handleLine(line(31045, 'STOREMISS:950500@950000', { d: DT, id: '7'.repeat(64) }), deps)
    let e = await index.get(DT)
    ok(r.action === 'accept' && e?.state === 'pending-storemiss', '16. seed pending-storemiss')

    // pending-storemiss + pending-storemiss (same d, different id) → no churn (first-wins)
    r = await handleLine(line(31045, 'STOREMISS:950600@950000', { d: DT, id: '8'.repeat(64) }), deps)
    e = await index.get(DT)
    ok(r.action === 'reject' && e?.bestK31045Id === '7'.repeat(64),
       '17. pending-storemiss + pending-storemiss → reject (no churn, first-wins)')

    // Seed a separate d-tag with pending-calendar so we can exercise
    // the pending-calendar + pending-storemiss = UPGRADE direction.
    const DC = '9'.repeat(64)
    r = await handleLine(line(31045, 'PENDING', { d: DC, id: 'a'.repeat(64) }), deps)
    e = await index.get(DC)
    ok(r.action === 'accept' && e?.state === 'pending-calendar', '18. seed pending-calendar (other d)')

    // pending-storemiss + pending-calendar (same d as DT) → REJECT.
    // Revised rank order (2026-05-21 PM): pending-storemiss > pending-calendar
    // because the storemiss event carries a BTC anchor while the calendar
    // event does not. The calendar arrival here would be a DOWNGRADE.
    r = await handleLine(line(31045, 'PENDING', { d: DT, id: 'b'.repeat(64) }), deps)
    e = await index.get(DT)
    ok(r.action === 'reject' && e?.state === 'pending-storemiss' && e?.bestK31045Id === '7'.repeat(64),
       '19. pending-storemiss + pending-calendar → REJECT (calendar is weaker; storemiss has BTC anchor)')

    // pending-calendar + pending-storemiss (same d as DC) → ACCEPT (upgrade).
    // The storemiss event carries the BTC anchor; the side-index must
    // adopt it so the hourly reindex can promote it to complete once
    // the local tip catches up past minHeight.
    r = await handleLine(line(31045, 'STOREMISS:951000@950000', { d: DC, id: 'c'.repeat(64) }), deps)
    e = await index.get(DC)
    ok(r.action === 'accept' && e?.state === 'pending-storemiss' && e?.minHeight === 951000 && e?.version === 2,
       '20. pending-calendar + pending-storemiss → UPGRADE (storemiss is stronger; this fixes the live 2026-05-21 publish failure)')

    // pending-storemiss → complete = upgrade (same d as DT, still storemiss).
    r = await handleLine(line(31045, 'VALID:949494', { d: DT, id: 'd'.repeat(64) }), deps)
    e = await index.get(DT)
    ok(r.action === 'accept' && e?.state === 'complete' && e?.minHeight === 949494 && e?.version === 2,
       '21. pending-storemiss → complete = UPGRADE (rank rises directly)')

    // complete + pending-calendar = reject
    r = await handleLine(line(31045, 'PENDING', { d: DT, id: 'e'.repeat(64) }), deps)
    e = await index.get(DT)
    ok(r.action === 'reject' && e?.state === 'complete', '22. complete + pending-calendar → reject (no downgrade)')

    // complete + pending-storemiss = reject
    r = await handleLine(line(31045, 'STOREMISS:951000@950000', { d: DT, id: 'f'.repeat(64) }), deps)
    e = await index.get(DT)
    ok(r.action === 'reject' && e?.state === 'complete', '23. complete + pending-storemiss → reject (no downgrade)')

    // complete + complete (better height) = upgrade
    r = await handleLine(line(31045, 'VALID:919300', { d: DT, id: 'aa'.repeat(32) }), deps)
    e = await index.get(DT)
    ok(r.action === 'accept' && e?.state === 'complete' && e?.minHeight === 919300 && e?.version === 3,
       '24. complete + complete (lower h) = UPGRADE')

    // complete + complete (worse height) = reject
    r = await handleLine(line(31045, 'VALID:949900', { d: DT, id: 'bb'.repeat(32) }), deps)
    e = await index.get(DT)
    ok(r.action === 'reject' && e?.minHeight === 919300 && e?.version === 3,
       '25. complete + complete (higher h) = reject')

    // pending-storemiss → complete = direct upgrade (per §9 decisions log)
    const DSC = 'cc'.repeat(32)
    r = await handleLine(line(31045, 'STOREMISS:950500@950000', { d: DSC, id: 'ee'.repeat(32) }), deps)
    ok(r.action === 'accept' && (await index.get(DSC))?.state === 'pending-storemiss', '26. seed pending-storemiss (other d)')
    r = await handleLine(line(31045, 'VALID:950500', { d: DSC, id: 'ff'.repeat(32) }), deps)
    e = await index.get(DSC)
    ok(r.action === 'accept' && e?.state === 'complete' && e?.version === 2,
       '27. pending-storemiss → complete = direct upgrade (no intermediate)')
  }

  // NEW: REMOVE-on-INVALID semantics.
  {
    const index = new InMemorySideIndex()
    const deps: Deps = { verify: mockVerify, index, now: () => 1700000000 }
    const DR = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
    const idA = '1111111111111111111111111111111111111111111111111111111111111111'
    const idB = '2222222222222222222222222222222222222222222222222222222222222222'

    // Seed pending-storemiss with idA
    let r = await handleLine(line(31045, 'STOREMISS:950500@950000', { d: DR, id: idA }), deps)
    let e = await index.get(DR)
    ok(r.action === 'accept' && e?.state === 'pending-storemiss' && e?.bestK31045Id === idA,
       '28. seed pending-storemiss with id=A')

    // INVALID arrives with DIFFERENT id (idB) → reject, side-index unchanged
    r = await handleLine(line(31045, 'INVALID', { d: DR, id: idB }), deps)
    e = await index.get(DR)
    ok(r.action === 'reject' && /^31045: invalid/.test(r.msg || '') && !/removed/.test(r.msg || ''),
       '29. INVALID with non-matching id → reject, NO removal')
    ok(e?.state === 'pending-storemiss' && e?.bestK31045Id === idA,
       '29b. side-index entry preserved (would have been deleted by mistake otherwise)')

    // INVALID arrives with MATCHING id (idA) → reject + REMOVE
    r = await handleLine(line(31045, 'INVALID', { d: DR, id: idA }), deps)
    ok(r.action === 'reject' && /pending-storemiss entry removed/.test(r.msg || ''),
       '30. INVALID with matching id on pending-storemiss → reject with REMOVE message')
    ok((await index.get(DR)) === null, '30b. side-index entry REMOVED')

    // INVALID arrives matching a COMPLETE prev → reject, do NOT remove
    const DR2 = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'
    r = await handleLine(line(31045, 'VALID:949494', { d: DR2, id: idA }), deps)
    ok(r.action === 'accept' && (await index.get(DR2))?.state === 'complete', '31. seed complete with id=A')
    r = await handleLine(line(31045, 'INVALID', { d: DR2, id: idA }), deps)
    ok(r.action === 'reject' && !/removed/.test(r.msg || ''), '32. INVALID matching complete → reject, NO removal')
    ok((await index.get(DR2))?.state === 'complete', '32b. complete entry preserved on INVALID with matching id')

    // INVALID arrives matching a pending-CALENDAR prev → reject, do NOT remove
    // (REMOVE only fires for pending-storemiss; pending-calendar's right answer is still "first-wins, ignore conflict")
    const DR3 = 'cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc'
    r = await handleLine(line(31045, 'PENDING', { d: DR3, id: idA }), deps)
    ok(r.action === 'accept' && (await index.get(DR3))?.state === 'pending-calendar', '33. seed pending-calendar with id=A')
    r = await handleLine(line(31045, 'INVALID', { d: DR3, id: idA }), deps)
    ok(r.action === 'reject' && !/removed/.test(r.msg || ''),
       '34. INVALID matching pending-calendar → reject, NO removal (REMOVE only fires for pending-storemiss)')
    ok((await index.get(DR3))?.state === 'pending-calendar', '34b. pending-calendar preserved')
  }

  console.error(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURE(S)`)
  process.exit(failures === 0 ? 0 : 1)
}

run()
