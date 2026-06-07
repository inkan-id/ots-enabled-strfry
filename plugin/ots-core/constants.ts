// src/lib/ots/constants.ts
//
// Pinned constants for Pillar-2 local-header-chain OTS verification.
// See OTS_UPDATES/pillar2_header_chain_design.md (authoritative) and
// OTS_UPDATES/pillar2_build_plan.md Phase 0.
//
// Bitcoin MAINNET only. No testnet rules anywhere (intentional).

/** Bitcoin mainnet genesis block hash (display/big-endian hex). */
export const BITCOIN_GENESIS_HASH =
  '000000000019d6689c085ae165831e934ff763ae46a2a6c172b3f1b60a8ce26f'

/**
 * Mainnet PoW limit = the difficulty-1 target (compact bits 0x1d00ffff).
 * Max allowed target; retarget result is clamped to be <= this.
 */
export const POW_LIMIT =
  0x00000000ffff0000000000000000000000000000000000000000000000000000n

/** Difficulty retarget interval (blocks). */
export const RETARGET_INTERVAL = 2016

/** Target seconds per block. */
export const TARGET_SPACING = 600

/** Target timespan per retarget window = 2016 * 600 = 1_209_600 s. */
export const TARGET_TIMESPAN = RETARGET_INTERVAL * TARGET_SPACING

/**
 * Confirmations a Bitcoin-anchored proof must have before we honour it
 * (reorg sidestep) AND the settle margin the release-build tool uses to
 * pick the checkpoint (checkpointHeight = networkTip - this).
 */
export const CONFIRMATIONS_REQUIRED = 6

/**
 * contentFloor — oldest block height whose OTS proofs we would ever
 * verify. The relay's operational window starts at the first Bitcoin
 * block on or shortly before 2025-11-01; proofs anchored below this
 * have no operational relevance for this deployment.
 * = (first block with header-time >= 2025-11-01T00:00:00Z) - ~1 day.
 * Block 921682 had time 2025-10-31T23:56:04Z; 921682 - 144 = 921538.
 * Informational: proofs anchored below this are reported UNVERIFIABLE.
 */
export const CONTENT_FLOOR = 921538

/**
 * assetLowerBound — first block height the shipped static asset
 * contains. MUST be a multiple of RETARGET_INTERVAL and at least one
 * full epoch below CONTENT_FLOOR, so every retarget boundary at-or-
 * above CONTENT_FLOOR has its period-start header (B - 2016) present
 * in the asset. (MUST-FIX 2.)
 *   largest 2016-multiple <= (CONTENT_FLOOR - 2016)
 *   = largest 2016-multiple <= 919522 = 456 * 2016 = 919296.
 * The release-build tool asserts ASSET_LOWER_BOUND % 2016 === 0 and
 * ASSET_LOWER_BOUND <= CONTENT_FLOOR - RETARGET_INTERVAL.
 */
export const ASSET_LOWER_BOUND = 919296

/** Static-asset binary format version (preamble magic trailer). */
export const ASSET_FORMAT_VERSION = 1

/** Raw Bitcoin block header size in bytes. */
export const HEADER_SIZE = 80

/** Compacted record: 32-byte merkle root (raw order) + 4-byte LE time. */
export const COMPACT_RECORD_SIZE = 36

/**
 * Full headers retained alongside the compacted bulk (trailing window)
 * for incremental-tip retarget math + shallow-reorg absorption. Two
 * 2016-epochs.
 */
export const TRAILING_FULL_HEADERS = 4032

/**
 * Public header-source APIs, primary first then fallbacks. UNTRUSTED:
 * every header is PoW/linkage/retarget-validated locally regardless of
 * source. The URLs live ONLY in the environment — there is no
 * hardcoded fallback in code. Set the comma-separated `.env`
 * `VITE_OTS_HEADER_SOURCES` (Vite injects it; vite-node provides it to
 * the release-build tool too). See `.env.example`.
 *
 * `HEADER_SOURCES` is the parsed list (possibly empty). Network call
 * sites must use `requireHeaderSources()`, which fails loudly with a
 * precise message if it was not configured (rather than silently
 * having no source). Resolution is lazy/at-use, so unrelated imports
 * of this module never throw.
 */
function resolveHeaderSources(): string[] {
  const raw = import.meta.env?.VITE_OTS_HEADER_SOURCES as
    | string
    | undefined
  if (!raw) return []
  return raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
}

export const HEADER_SOURCES: string[] = resolveHeaderSources()

export function requireHeaderSources(): string[] {
  if (HEADER_SOURCES.length === 0) {
    throw new Error(
      'VITE_OTS_HEADER_SOURCES is not configured. Set it in .env ' +
        '(comma-separated public Bitcoin header API base URLs, primary ' +
        'first) — see .env.example. Headers are validated locally ' +
        'regardless of source.',
    )
  }
  return HEADER_SOURCES
}
