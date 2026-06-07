// Standalone core decision pipeline (whitelist-independent; see
// plugin/INTEGRATION.md). Pure logic; the OTS verifier and the
// side-index are injected so this is unit-testable without a real
// header store, real proofs, strfry, or file side index.
//
// strfry write-policy protocol (grounded in PluginEventSifter.h):
//   stdin : {"type":"new","event":{...},...}            one JSON/line
//   stdout: {"id":"<event.id>","action":"accept|reject|shadowReject"
//            [,"msg":...]}                               one JSON/line
//   `id` MUST echo the event id or strfry throws "id mismatch".

import type { OtsVerifyResult } from '../ots-core/verifier'
import { SideIndex, SideIndexEntry, OtsState } from './sideIndex'
import { CONTENT_FLOOR } from '../ots-core/constants'

export const KIND_31045 = 31045

export interface NostrEvent {
  id?: string
  pubkey?: string
  kind?: number
  tags?: string[][]
  content?: string
}

export interface StrfryRequest {
  type?: string
  event?: NostrEvent
}

export interface StrfryResponse {
  id: string
  action: 'accept' | 'reject' | 'shadowReject'
  msg?: string
}

export type VerifyFn = (input: {
  referenceEventId: string
  referenceEventSig: string
  otsBase64: string
}) => Promise<OtsVerifyResult>

export interface Deps {
  verify: VerifyFn
  index: SideIndex
  now: () => number // unix seconds
  /** OPTIONAL outer access-control layer (L0). Injected ONLY by
   *  deployments that have one; the
   *  core stays whitelist-INDEPENDENT (§0). Returns a reject to
   *  short-circuit, or null to fall through to L1/L2 unchanged. */
  preGate?: (ev: NostrEvent) => { action: 'reject'; msg: string } | null
}

const HEX64 = /^[0-9a-f]{64}$/
const HEX128 = /^[0-9a-f]{128}$/

function tag(ev: NostrEvent, name: string): string | undefined {
  const t = ev.tags?.find((x) => Array.isArray(x) && x[0] === name)
  return t?.[1]
}

interface Candidate {
  state: OtsState
  minHeight: number
}

// Strict precedence: complete > pending-storemiss > pending-calendar.
// Never downgrade; same-state same-kind = no churn; among complete the
// lower minHeight wins (earlier = better).
//
// Rationale for storemiss > calendar (revised 2026-05-21 PM after live
// observation of pending-calendar + storemiss-upgrade rejections):
// - pending-storemiss carries an actual BTC anchor that the relay
//   will eventually be able to verify locally (once tail-sync catches
//   up past minHeight) and the reindex job will then upgrade it to
//   `complete`.
// - pending-calendar carries no Bitcoin attestation at all — only a
//   promise from calendars. It cannot be self-promoted; the only
//   way to "fulfill" it is for the hub to publish a separate later
//   event carrying the BTC anchor, which arrives as a DIFFERENT id.
// - So the storemiss event is strictly closer to becoming `complete`
//   than the calendar-pending event is. The side-index must keep
//   the more-authoritative version (storemiss); accepting the
//   storemiss arrival also lets strfry's NIP-33 replaceable-kind
//   handling drop the older calendar-pending event from its DB.
// - Splice consequence: pending-storemiss is invisible to splice
//   (§3.2 safety property). The modal will briefly show "no valid
//   BTC timestamp" until the next advance+reindex pass upgrades to
//   complete. That visible regression is the right tradeoff vs.
//   permanently losing the BTC-anchored proof.
function rank(s: OtsState): number {
  // higher = better
  switch (s) {
    case 'complete': return 3
    case 'pending-storemiss': return 2
    case 'pending-calendar': return 1
  }
}

function isStrictlyBetter(
  cand: Candidate,
  prev: SideIndexEntry | null,
): boolean {
  if (!prev) return true
  const rc = rank(cand.state)
  const rp = rank(prev.state)
  if (rc > rp) return true   // upgrade
  if (rc < rp) return false  // downgrade — refused
  // Same rank:
  if (cand.state === 'complete') {
    // Lower bitcoin height = earlier proof = better.
    return cand.minHeight < prev.minHeight
  }
  // pending-calendar / pending-storemiss: first-wins, no churn.
  return false
}

/** Decide a single (already-parsed) event. Never throws for the
 *  fast-path; may throw only inside the 31045 branch (the caller
 *  fail-closes that — see handleLine). */
export async function decide(
  ev: NostrEvent,
  deps: Deps,
): Promise<{ action: StrfryResponse['action']; msg?: string }> {
  // L0 - optional outer gate. Absent on
  // a no-whitelist deployment ⇒ zero effect (standalone invariant).
  if (deps.preGate) {
    const blocked = deps.preGate(ev)
    if (blocked) return blocked
  }

  // L1 — kind fast-path. Everything that is not an OTS attestation is
  // accepted instantly (one int compare). This is what keeps the
  // plugin safe even with NO upstream whitelist.
  if (ev.kind !== KIND_31045) return { action: 'accept' }

  // L2 — OTS gate.
  const d = (tag(ev, 'd') || '').toLowerCase()
  const s = (tag(ev, 's') || '').toLowerCase()
  const content = ev.content
  if (!HEX64.test(d)) return { action: 'reject', msg: '31045: missing/invalid d (ref id)' }
  if (!HEX128.test(s)) return { action: 'reject', msg: '31045: missing/invalid s (ref sig)' }
  if (typeof content !== 'string' || content.length === 0) {
    return { action: 'reject', msg: '31045: empty ots content' }
  }

  const r = await deps.verify({
    referenceEventId: d,
    referenceEventSig: s,
    otsBase64: content,
  })

  const k31045Id = (ev.id || '').toLowerCase()

  let cand: Candidate
  if (r.verdict === 'VALID') {
    if (typeof r.bitcoinHeight !== 'number') {
      return { action: 'reject', msg: '31045: VALID without bitcoinHeight' }
    }
    cand = { state: 'complete', minHeight: r.bitcoinHeight }
  } else if (r.verdict === 'INVALID') {
    // REMOVE-on-INVALID for a matching pending-storemiss entry:
    // when an event we earlier accepted as pending-storemiss later
    // verifies INVALID against fresh headers, it is conclusively bogus.
    // The reindex job feeds this case to us. We REMOVE the side-index
    // entry so the splice ignores it. See §3.3 / §3.4 of
    // 
    if (HEX64.test(k31045Id)) {
      const prev = await deps.index.get(d)
      if (prev?.state === 'pending-storemiss' && prev.bestK31045Id === k31045Id) {
        await deps.index.delete(d)
        return {
          action: 'reject',
          msg: `31045: invalid (${r.reason}) — pending-storemiss entry removed (conclusively refuted by reindex)`,
        }
      }
    }
    return { action: 'reject', msg: `31045: invalid (${r.reason})` }
  } else {
    // UNVERIFIABLE — sub-classify:
    //   - attestationHeights.length === 0 + pendingCalendars.length > 0
    //       → pending-calendar
    //   - any attestation is too-recent (h > localTip)
    //       → pending-storemiss (HOLD; minHeight = min(too-recent heights))
    //   - else (only too-old / unsupported / store transient gap)
    //       → REJECT (unrecoverable)
    const heights = r.attestationHeights ?? []
    const tip = r.localTip ?? 0
    const tooRecent = heights.filter((h) => h > tip)
    if (heights.length === 0 && r.pendingCalendars && r.pendingCalendars.length > 0) {
      cand = { state: 'pending-calendar', minHeight: 0 }
    } else if (tooRecent.length > 0) {
      // HOLD. minHeight is the smallest height at which new verifier
      // information will become available as the store tail-syncs
      // forward. Using min(all heights) would be wrong — already-known-
      // INVALID in-range attestations would cause the advance loop to
      // re-verify on every pass with no new information. See §5.1.
      cand = { state: 'pending-storemiss', minHeight: Math.min(...tooRecent) }
    } else {
      // No too-recent attestation ⇒ no recovery path. Reject.
      return { action: 'reject', msg: `31045: unverifiable (${r.reason})` }
    }
  }

  const prev = await deps.index.get(d)
  if (!isStrictlyBetter(cand, prev)) {
    return {
      action: 'reject',
      msg: `31045: not better than stored (${prev?.state}/${prev?.minHeight})`,
    }
  }

  // Record a POINTER to this 31045 (its own event id), not the proof.
  // strfry has validated this event's id on ingest before calling us;
  // the C++ splice fetches THIS event from strfry's own DB for the
  // proof bytes. (No proof duplication.)
  if (!HEX64.test(k31045Id)) {
    return { action: 'reject', msg: '31045: missing/invalid event id' }
  }
  const version = (prev?.version ?? 0) + 1
  const entry: SideIndexEntry = {
    version,
    state: cand.state,
    minHeight: cand.minHeight,
    verifiedAtUnix: deps.now(),
    bestK31045Id: k31045Id,
  }
  await deps.index.put(d, entry)
  return { action: 'accept' }
}

/** Parse one stdin line → produce the response object. Fail-closed and
 *  never throws: the loop in main.ts must always emit exactly one
 *  response per request, with `id` echoed. */
export async function handleLine(
  line: string,
  deps: Deps,
): Promise<StrfryResponse> {
  let req: StrfryRequest
  try {
    req = JSON.parse(line)
  } catch {
    return { id: '', action: 'reject', msg: 'blocked: invalid plugin request' }
  }
  const ev = req?.event ?? {}
  const id = typeof ev.id === 'string' ? ev.id : ''
  try {
    const { action, msg } = await decide(ev, deps)
    return { id, action, msg }
  } catch (e) {
    // Reached only inside the 31045 branch (fast-path already returned
    // for everything else). Fail CLOSED — never crash the loop.
    return {
      id,
      action: 'reject',
      msg: `blocked: plugin internal error (${String(e)})`,
    }
  }
}
