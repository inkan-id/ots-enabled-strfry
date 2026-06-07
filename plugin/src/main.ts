// Process entrypoint: stdin→stdout strfry write-policy loop with the
// robustness mandate (pillar3_plugin_spec.md §6). The decision logic is
// in core.ts (pure, tested). main.ts only does transport + wiring +
// time-boxing + strict 1:1 serialization.

import * as readline from 'node:readline'
import { handleLine, Deps, VerifyFn } from './core'
import { FileSideIndex } from './fileSideIndex'
import { makeWarmStore } from './headerStoreNode'
import { makeWhitelistGate } from './whitelistGate'

const VERIFY_DEADLINE_MS = 3000 // ≪ strfry relay.writePolicy.timeoutSeconds (10s)

function timebox<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`${what} timeout`)), ms)
    if (typeof t.unref === 'function') t.unref()
    p.then(
      (v) => {
        clearTimeout(t)
        resolve(v)
      },
      (e) => {
        clearTimeout(t)
        reject(e)
      },
    )
  })
}

async function main() {
  const warm = makeWarmStore()
  warm.ready.then(
    () => console.error('[ots-write-policy] header store warm (ready)'),
    (e) =>
      console.error(
        `[ots-write-policy] header store warmup error (will retry per-event): ${String(
          e,
        )}`,
      ),
  )

  // Verify is reached ONLY for kind-31045 (core L1 fast-path returns
  // first for everything else — so non-OTS ingest is never delayed by
  // warmup). Warmup wait is one-time and intentionally NOT inside the
  // per-event timebox; the verify itself IS time-boxed.
  const verify: VerifyFn = async (input) => {
    await warm.ready
    return timebox(warm.verify(input), VERIFY_DEADLINE_MS, 'verify')
  }

  // Index path is REQUIRED and NEVER host-hardcoded (generality
  // invariant): the C++ splice opens this same dir read-only.
  const indexDir = process.env.OTS_INDEX_DIR
  if (!indexDir) {
    console.error(
      '[ots-write-policy] FATAL: OTS_INDEX_DIR is not set (the file ' +
        'side-index dir shared read-only with the C++ splice). Refusing ' +
        'to start - set it in the strfry writePolicy plugin command.',
    )
    process.exit(1)
  }

  // Optional L0 whitelist. Absent => pure standalone.
  const wlPath = process.env.OTS_WHITELIST_PATH
  const preGate = wlPath ? makeWhitelistGate(wlPath) : undefined
  console.error(
    preGate
      ? `[ots-write-policy] L0 whitelist ACTIVE (${wlPath})`
      : '[ots-write-policy] standalone (no L0 whitelist)',
  )

  const deps: Deps = {
    verify,
    index: new FileSideIndex(indexDir),
    now: () => Math.floor(Date.now() / 1000),
    preGate,
  }

  // Block until the warm store is ready (with a safety timeout).
  // Guarantees bootstrap completes BEFORE any stdin event can be
  // queued or 'close' can fire — eliminating stdio-buffering /
  // scheduling races. Verified 2026-05-20: systemd-driven reindex
  // exited mid-bootstrap despite the loopPin below (Node's
  // process.exit doesn't wait for stdio writes / pending I/O when
  // stderr is a pipe to journald, and chain.finally can fire before
  // pending side-index writeFile/rename calls complete). Cost: a
  // one-time ~50-200ms blocking wait at process startup. The live
  // strfry plugin pays it once at boot (events buffer in the pipe);
  // offline reindex/backfill pays it once per invocation.
  const READY_TIMEOUT_MS = 30000
  try {
    await Promise.race([
      warm.ready,
      new Promise<void>((_, reject) =>
        setTimeout(
          () =>
            reject(new Error(`warm.ready timed out after ${READY_TIMEOUT_MS}ms`)),
          READY_TIMEOUT_MS,
        ),
      ),
    ])
  } catch (e) {
    console.error(
      `[ots-write-policy] startup wait: ${String(e)} — continuing; per-event verify will time-box.`,
    )
  }

  const rl = readline.createInterface({
    input: process.stdin,
    crlfDelay: Infinity,
  })

  // Pin the event loop alive until chain.finally (below) executes.
  // The hot-reload poller in headerStoreNode is intentionally
  // `.unref()`'d (so the live plugin exits cleanly when strfry stops
  // it); once stdin closes there's no other handle holding the loop.
  // Without this pin, the OFFLINE-tool case (small N events; stdin
  // EOF arrives before async bootstrap resolves) races: the loop
  // empties between readFile completing and the first side-index
  // writeFile being scheduled, so the process exits before
  // warm.ready resolves and no events get verified. Cleared in
  // 'close' once chain settles.
  const loopPin = setInterval(() => {}, 60000)

  // strfry is strictly one-request/one-response and serial. Chain
  // handling so responses never interleave or get reordered.
  let chain: Promise<void> = Promise.resolve()
  rl.on('line', (line) => {
    chain = chain.then(async () => {
      let out: string
      try {
        const resp = await handleLine(line, deps)
        out = JSON.stringify(resp)
      } catch (e) {
        // handleLine is designed never to throw; this is last-resort
        // belt-and-suspenders so the loop can never die on one event.
        out = JSON.stringify({
          id: '',
          action: 'reject',
          msg: `blocked: plugin fatal (${String(e)})`,
        })
      }
      process.stdout.write(out + '\n')
    })
  })

  rl.on('close', () => {
    chain.finally(() => {
      clearInterval(loopPin)
      process.exit(0)
    })
  })
}

main().catch((e) => {
  console.error(`[ots-write-policy] fatal: ${String(e)}`)
  process.exit(1)
})
