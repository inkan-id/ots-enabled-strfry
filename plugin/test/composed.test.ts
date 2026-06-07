// Proves optional L0 whitelist semantics prepended to the unchanged
// standalone core. Asserts L0
// short-circuits before L1/L2, faithful legacy behaviour/messages,
// fail-closed, mtime reload, and that absent preGate = pure standalone
// (regression). No native deps.
//   npm test

import { writeFileSync, mkdtempSync, utimesSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { handleLine, Deps } from '../src/core'
import { InMemorySideIndex } from '../src/sideIndex'
import { makeWhitelistGate } from '../src/whitelistGate'
import type { OtsVerifyResult } from '../ots-core/verifier'

let fail = 0
const ok = (c: boolean, m: string) => {
  if (!c) { fail++; console.error('  ✗ ' + m) } else console.error('  ✓ ' + m)
}

const ALLOWED = 'a'.repeat(64)
const NOTLISTED = 'b'.repeat(64)
const D = '0'.repeat(64)
const S = 'c'.repeat(128)

let verifyCalls = 0
const mockVerify = async (): Promise<OtsVerifyResult> => {
  verifyCalls++
  return { verdict: 'VALID', reason: 'ok', bitcoinHeight: 949494 }
}

function line(pubkey: string, kind: number, content = 'x') {
  return JSON.stringify({
    type: 'new',
    event: { id: 'e'.repeat(64), pubkey, kind, tags: [['d', D], ['s', S]], content },
  })
}

async function run() {
  const dir = mkdtempSync(join(tmpdir(), 'wl-'))
  const wl = join(dir, 'wl.json')
  writeFileSync(wl, JSON.stringify({ allowedPubkeys: [ALLOWED] }))

  const gate = makeWhitelistGate(wl)
  const deps: Deps = {
    verify: mockVerify,
    index: new InMemorySideIndex(),
    now: () => 1700000000,
    preGate: gate,
  }

  // 1. non-whitelisted pubkey, kind 31045 → rejected at L0, verify NOT called
  verifyCalls = 0
  let r = await handleLine(line(NOTLISTED, 31045), deps)
  ok(r.action === 'reject' && /not whitelisted/.test(r.msg || ''), '1. non-whitelisted → L0 reject (legacy msg)')
  ok(verifyCalls === 0, '1b. L0 short-circuits BEFORE any OTS verify')

  // 2. whitelisted pubkey, kind 1 → L0 passes, L1 fast-path accept
  r = await handleLine(line(ALLOWED, 1), deps)
  ok(r.action === 'accept', '2. whitelisted kind!=31045 → accept (L0 pass → L1)')

  // 3. whitelisted pubkey, kind 31045 → L0 passes, reaches L2 (verify VALID) → accept
  verifyCalls = 0
  r = await handleLine(line(ALLOWED, 31045), deps)
  ok(r.action === 'accept' && verifyCalls === 1, '3. whitelisted 31045 → reaches L2, accept')

  // 4. invalid pubkey shape → legacy "invalid event pubkey"
  r = await handleLine(line('zz', 1), deps)
  ok(r.action === 'reject' && /invalid event pubkey/.test(r.msg || ''), '4. bad pubkey → legacy reject msg')

  // 5. whitelist file removed/invalid → FAIL CLOSED on next event
  writeFileSync(wl, 'not json{')
  utimesSync(wl, new Date(), new Date(Date.now() + 1000)) // bump mtime
  r = await handleLine(line(ALLOWED, 1), deps)
  ok(r.action === 'reject' && /whitelist unavailable/.test(r.msg || ''), '5. invalid whitelist → fail-closed (legacy msg)')

  // 6. mtime reload: fix file → allowed again
  writeFileSync(wl, JSON.stringify({ allowedPubkeys: [ALLOWED] }))
  utimesSync(wl, new Date(), new Date(Date.now() + 2000))
  r = await handleLine(line(ALLOWED, 1), deps)
  ok(r.action === 'accept', '6. mtime reload picks up fixed whitelist')

  // 7. regression: NO preGate ⇒ pure standalone (non-whitelisted pubkey accepted for kind 1)
  const depsNoGate: Deps = { verify: mockVerify, index: new InMemorySideIndex(), now: () => 1700000000 }
  r = await handleLine(line(NOTLISTED, 1), depsNoGate)
  ok(r.action === 'accept', '7. no preGate ⇒ standalone unchanged (whitelist-independent)')

  console.error(fail === 0 ? '\nCOMPOSED OK' : `\n${fail} FAILURE(S)`)
  process.exit(fail === 0 ? 0 : 1)
}

run().catch((e) => { console.error('ERR', e); process.exit(1) })
