// Loopback e2e client: connects to the patched strfry over ws, signs
// & publishes a REAL-corpus-backed kind-31045 (throwaway key — strfry
// sig-check must pass; the OTS proof inside is the real NIP-3B corpus
// proof), then REQs the staged reference event and asserts the C++
// splice did / didn't happen.
//
// Run via jumble's vite-node (resolves @noble/*):
//   cd <jumble> && vite-node <repo>/plugin/test/e2e/e2e-client.mjs \
//     <wsUrl> <jumbleOtsTestFile>
//
// argv: [wsUrl, jumbleTestFile]
import { readFileSync } from 'node:fs'
import { schnorr } from '@noble/curves/secp256k1'
import { sha256 } from '@noble/hashes/sha256'

const [, , WS, JTEST] = process.argv
const enc = new TextEncoder()
const hex = (u) => Buffer.from(u).toString('hex')

// real corpus (id+sig of the target event, and the real .ots blob)
const src = readFileSync(JTEST, 'utf8')
const grab = (n) => src.match(new RegExp(`const ${n} =\\s*'([^']+)'`))[1]
const D = grab('NIP3B_D'), S = grab('NIP3B_S'), C = grab('NIP3B_CONTENT')

function signEvent(tmpl) {
  const sk = schnorr.utils.randomPrivateKey()
  const pk = hex(schnorr.getPublicKey(sk))
  const created_at = Math.floor(Date.now() / 1000)
  const serial = JSON.stringify([0, pk, created_at, tmpl.kind, tmpl.tags, tmpl.content])
  const idBytes = sha256(enc.encode(serial))
  const id = hex(idBytes)
  const sig = hex(schnorr.sign(idBytes, sk)) // NIP-01: schnorr over the 32-byte id
  return { id, pubkey: pk, created_at, kind: tmpl.kind, tags: tmpl.tags, content: tmpl.content, sig }
}

let fails = 0
const ok = (c, m) => { if (!c) { fails++; console.log('  FAIL ' + m) } else console.log('  ok   ' + m) }

function rpc(ws, sendObj, until, timeoutMs = 8000) {
  return new Promise((resolve, reject) => {
    const got = []
    const t = setTimeout(() => reject(new Error('timeout waiting; got=' + JSON.stringify(got))), timeoutMs)
    ws.addEventListener('message', (ev) => {
      let m; try { m = JSON.parse(ev.data) } catch { return }
      got.push(m)
      if (until(m, got)) { clearTimeout(t); resolve(got) }
    })
    if (sendObj) ws.send(JSON.stringify(sendObj))
  })
}

const open = (url) => new Promise((res, rej) => {
  const ws = new WebSocket(url)
  ws.addEventListener('open', () => res(ws))
  ws.addEventListener('error', (e) => rej(new Error('ws error ' + (e?.message || ''))))
})

const main = async () => {
  const ws = await open(WS)

  // 1. publish a genuinely-signed kind-31045 carrying the real proof
  const ev31045 = signEvent({ kind: 31045, tags: [['d', D], ['s', S]], content: C })
  const okMsgs = await rpc(ws, ['EVENT', ev31045], (m) => m[0] === 'OK' && m[1] === ev31045.id)
  const okm = okMsgs.find((m) => m[0] === 'OK')
  ok(okm && okm[2] === true, `relay+plugin ACCEPT real 31045 (OK true) [${okm && okm[3] || ''}]`)

  // 2. REQ the staged reference event (kind 1, id=D) → must be SPLICED
  const sub = 's1'
  const got = await rpc(ws, ['REQ', sub, { ids: [D] }], (_m, all) => all.some((x) => x[0] === 'EOSE' && x[1] === sub))
  const evt = got.find((m) => m[0] === 'EVENT' && m[1] === sub)
  ok(!!evt, 'REQ {ids:[D]} returns the reference event')
  if (evt) {
    const e = evt[2]
    ok(e.id === D && e.kind === 1, 'returned event is the kind-1 ref (id=D)')
    ok(e.ots && typeof e.ots === 'object', 'reference event is SPLICED with `ots` (C++ read-splice live)')
    ok(e.ots && e.ots.st === 'complete' && e.ots.h === 949494,
       `spliced ots = complete @949494 (got ${e.ots && e.ots.st}/${e.ots && e.ots.h})`)
  }
  ws.send(JSON.stringify(['CLOSE', sub]))

  // 3. monotone: re-publish the SAME proof → plugin rejects "not better"
  const ev2 = signEvent({ kind: 31045, tags: [['d', D], ['s', S]], content: C })
  const ok2 = (await rpc(ws, ['EVENT', ev2], (m) => m[0] === 'OK' && m[1] === ev2.id)).find((m) => m[0] === 'OK')
  ok(ok2 && ok2[2] === false && /not better/.test(ok2[3] || ''),
     `re-submit same proof → REJECT "not better" (monotone) [${ok2 && ok2[3] || ''}]`)

  // 4. the 31045 itself, when REQ'd, must NOT be spliced (no recursion)
  const sub2 = 's2'
  const g2 = await rpc(ws, ['REQ', sub2, { kinds: [31045], '#d': [D] }],
                       (_m, all) => all.some((x) => x[0] === 'EOSE' && x[1] === sub2))
  const k31 = g2.find((m) => m[0] === 'EVENT' && m[1] === sub2)
  ok(!!k31, 'REQ kind-31045 returns the stored best 31045')
  ok(k31 && !k31[2].ots, '31045 itself is NOT spliced (never composes onto 31045)')
  ws.send(JSON.stringify(['CLOSE', sub2]))

  ws.close()
  console.log(fails === 0 ? 'CLIENT-PASS' : `CLIENT-FAIL(${fails})`)
  process.exit(fails === 0 ? 0 : 1)
}
main().catch((e) => { console.log('CLIENT-ERROR ' + (e && e.stack || e)); process.exit(2) })
