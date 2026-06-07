// Optional L0 access-control gate. This preserves the simple JSON
// whitelist semantics used by the original deployment while keeping
// the generic OTS core independent of any access-control policy.
//
// This lives OUTSIDE core.ts on purpose: the standalone OTS core must
// remain whitelist-independent (§0). main.ts injects this as
// Deps.preGate ONLY when OTS_WHITELIST_PATH is set; absent => pure
// standalone, zero effect.

import * as fs from 'node:fs'
import type { NostrEvent } from './core'

const HEX64 = /^[0-9a-f]{64}$/

type Reject = { action: 'reject'; msg: string }

export function makeWhitelistGate(
  whitelistPath: string,
): (ev: NostrEvent) => Reject | null {
  let cachedMtimeMs: number | null = null
  let allowed = new Set<string>()
  let cacheValid = false

  function parse(obj: unknown): Set<string> {
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
      throw new Error('whitelist JSON must be a JSON object')
    }
    const arr = (obj as { allowedPubkeys?: unknown }).allowedPubkeys
    if (!Array.isArray(arr)) {
      throw new Error('whitelist JSON must contain array "allowedPubkeys"')
    }
    const out = new Set<string>()
    for (const v of arr) {
      if (typeof v !== 'string') throw new Error('allowed pubkey not a string')
      const pk = v.trim().toLowerCase()
      if (!HEX64.test(pk)) throw new Error(`invalid pubkey: ${v}`)
      out.add(pk)
    }
    return out
  }

  function refresh(): void {
    try {
      const st = fs.statSync(whitelistPath)
      if (cachedMtimeMs !== null && st.mtimeMs === cachedMtimeMs && cacheValid) {
        return
      }
      const parsed = parse(JSON.parse(fs.readFileSync(whitelistPath, 'utf8')))
      cachedMtimeMs = st.mtimeMs
      allowed = parsed
      cacheValid = true
      console.error(`[whitelist-L0] loaded ${allowed.size} pubkey(s)`) // matches legacy logging intent
    } catch (e) {
      cachedMtimeMs = null
      allowed = new Set()
      cacheValid = false
      console.error(
        `[whitelist-L0] FAIL-CLOSED: unavailable/invalid: ${String(
          (e as Error)?.message ?? e,
        )}`,
      )
    }
  }

  refresh() // initial load (fail-closed if it doesn't work)

  return (ev: NostrEvent): Reject | null => {
    refresh()
    if (!cacheValid) {
      return { action: 'reject', msg: 'blocked: relay whitelist unavailable' }
    }
    const pubkey =
      typeof ev.pubkey === 'string' ? ev.pubkey.trim().toLowerCase() : ''
    if (!HEX64.test(pubkey)) {
      return { action: 'reject', msg: 'blocked: invalid event pubkey' }
    }
    if (allowed.has(pubkey)) return null // → fall through to L1/L2
    return { action: 'reject', msg: 'blocked: pubkey not whitelisted' }
  }
}
