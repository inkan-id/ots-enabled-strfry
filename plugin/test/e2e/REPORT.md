# OTS-enabled strfry loopback e2e results

Run: 2026-06-06T17:34:23Z · patched strfry `strfry 1.1.0-4-ge53d8de+ots`
Patched binary: `build/workspace/strfry/strfry` (0001+0010) · plugin: bundled `dist/ots-write-policy.mjs` · real NIP-3B corpus proof.

## Method (option 1)

- Reference note (kind 1, `id=0f415209be3655f8e6f2256cd20384f045f4e0818649813e41a5c9bb218dce77`) staged via `strfry import --no-verify` (we lack its original sig — only the *carrier* is a stand-in; the OTS proof is real and really verified).
- A genuinely-signed (throwaway key) kind-31045 carrying the **real** NIP-3B `.ots` (d/s = the target's id/sig) published over ws ⇒ strfry sig-check passes ⇒ writePolicy plugin verifies the real proof.

## Results

| check | result |
|---|---|
| Client suite (publish/REQ/splice/monotone/no-recursion) | ✅ PASS |
| Canonical-at-rest (`strfry scan` ref event has NO `ots`) | ✅ PASS |
| Best 31045 stored (`strfry scan` kind 31045 present) | ✅ PASS |
| C++ fail-open (no `OTS_INDEX_DIR` ⇒ REQ canonical, no crash) | ✅ PASS |
| **Overall** | ✅ PASS |

<details><summary>client log</summary>

```
  ok   relay+plugin ACCEPT real 31045 (OK true) []
  ok   REQ {ids:[D]} returns the reference event
  ok   returned event is the kind-1 ref (id=D)
  ok   reference event is SPLICED with `ots` (C++ read-splice live)
  ok   spliced ots = complete @949494 (got complete/949494)
  ok   re-submit same proof → REJECT "not better" (monotone) [31045: not better than stored (complete/949494)]
  ok   REQ kind-31045 returns the stored best 31045
  ok   31045 itself is NOT spliced (never composes onto 31045)
CLIENT-PASS
```
</details>

## Deferred — option (2) (DO NOT FORGET)

Use a **genuinely-fetched real reference event** (the actual signed event whose id is the corpus target) ingested *normally* (no `--no-verify`), for a fully-real end-to-end with zero stand-in. Also: a true **negentropy-wire** sync between two patched instances asserting the synced event is canonical (here approximated by `strfry scan`, which shares the non-`sendEvent` getEventJson path with mesh sync; the monotone height-downgrade math is unit-proven in `core.test.ts`).
