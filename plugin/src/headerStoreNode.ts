// Builds the warm, process-wide HeaderStore for the plugin and a
// `verify` bound to it.
//
// OFFLINE by construction: InMemoryKv + fetchAsset reads the static
// committed window from local disk + the pinned baked checkpoint +
// skipCrossCheck + NO network (no getNetworkTip ⇒ ots-core tailSync
// no-ops). The relay never does network in the verify hot path.
//
// HOT-RELOAD: the static asset is kept current out-of-band by a
// scheduled re-bake job (see tools/advance + DEPLOYMENT.md) which
// atomically replaces OTS_ASSET_DIR/<ASSET_FILENAME> with a window
// extended FORWARD (the model-C generalized loader accepts an asset
// whose top is ≥ the fixed baked checkpoint, which it must still
// contain byte-exact at CHECKPOINT_HEIGHT). This module polls that file
// and, on change, builds + fully re-validates a fresh offline store and
// ATOMICALLY swaps the active store. It NEVER degrades: a torn/invalid
// asset is rejected by the loader, the swap doesn't happen, and the
// last-good store keeps serving. strfry is never restarted; client
// connections are untouched.
//
// Reuses the pinned Pillar-2 verifier verbatim (ots-core/) — the
// trust-bearing logic is NOT reimplemented here.

import { readFile, stat } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { HeaderStore, InMemoryKv } from '../ots-core/headerStore'
import { verifyOtsAgainstLocalHeaders } from '../ots-core/verifier'
import { ASSET_FILENAME } from '../ots-core/generated/bakedCheckpoint'
import type { VerifyFn } from './core'

const RELOAD_POLL_MS = Number(process.env.OTS_ASSET_POLL_MS || 60000)

function assetPath(filename: string): string {
  if (process.env.OTS_ASSET_DIR) {
    return `${process.env.OTS_ASSET_DIR.replace(/\/$/, '')}/${filename}`
  }
  return fileURLToPath(new URL(`../asset/${filename}`, import.meta.url))
}

function buildStore(): HeaderStore {
  return new HeaderStore({
    kv: new InMemoryKv(),
    // checkpoint omitted ⇒ ots-core default = pinned generated
    // bakedCheckpoint (the FIXED, immovable deep trust anchor). The
    // model-C loader accepts an asset whose top is ≥ that checkpoint as
    // long as it contains the checkpoint header byte-exact at its height.
    skipCrossCheck: true,
    fetchAsset: async (filename: string) =>
      new Uint8Array(await readFile(assetPath(filename))),
    // no getNetworkTip ⇒ tailSync no-ops (offline; the re-bake job
    // keeps the static asset current instead).
  })
}

export interface WarmStore {
  ready: Promise<void>
  verify: VerifyFn
}

export function makeWarmStore(): WarmStore {
  const path = assetPath(ASSET_FILENAME)

  let active: HeaderStore | null = null
  let resolveReady!: () => void
  // Resolves on the FIRST store that successfully warms (store0 if its
  // asset is valid; otherwise the first hot-reload that succeeds — so a
  // bad asset at startup self-heals once a valid one is installed).
  const ready = new Promise<void>((res) => {
    resolveReady = res
  })
  const adopt = (s: HeaderStore) => {
    active = s
    resolveReady() // Promise resolves once; idempotent thereafter
  }

  const s0 = buildStore()
  s0.ensureReady().then(
    () => {
      adopt(s0)
      console.error('[ots-write-policy] header store warm (ready)')
    },
    (e) =>
      console.error(
        `[ots-write-policy] initial asset warm error (will hot-reload when a valid asset appears): ${String(
          e,
        )}`,
      ),
  )

  const verify: VerifyFn = (input) => {
    if (!active) {
      // Unreachable in practice: main awaits `ready` before verifying,
      // and `ready` only resolves once a store is active. Fail-closed
      // just in case.
      return Promise.reject(new Error('header store not ready'))
    }
    return verifyOtsAgainstLocalHeaders({ ...input, store: active })
  }

  // Hot-reload poller.
  let lastSig = ''
  const sig = async (): Promise<string> => {
    try {
      const s = await stat(path)
      return `${s.size}:${s.mtimeMs}`
    } catch {
      return ''
    }
  }
  void sig().then((s) => {
    lastSig = s
  })
  const timer = setInterval(() => {
    void (async () => {
      const s = await sig()
      if (!s || s === lastSig) return
      // Mark seen BEFORE attempting: if this exact asset fails to load
      // we won't retry the identical bytes in a tight loop; we retry
      // only when the file changes again (i.e. the next successful
      // re-bake). The current store keeps serving meanwhile.
      lastSig = s
      const next = buildStore()
      try {
        await next.ensureReady()
        adopt(next) // atomic swap; in-flight verifies on the old store finish fine
        console.error(
          `[ots-write-policy] header store hot-reloaded (asset changed; tip=${next.tipHeight()})`,
        )
      } catch (e) {
        console.error(
          `[ots-write-policy] asset hot-reload REJECTED — keeping current store (no degrade): ${String(
            e,
          )}`,
        )
      }
    })()
  }, RELOAD_POLL_MS)
  if (typeof timer.unref === 'function') timer.unref()

  return { ready, verify }
}
