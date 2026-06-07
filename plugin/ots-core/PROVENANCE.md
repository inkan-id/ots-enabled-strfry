# plugin/ots-core — pinned mirror of an OTS verifier

Verbatim copy of `src/lib/ots/{verifier,otsWalk,leaf,primitives,
headerStore,headerValidator,headerWindowFile,constants}.ts` +
`generated/bakedCheckpoint.ts`, from upstream commit:

    b48124a9dfbc16f222047b0510f3cfbbcb3c34ff
    (2026-05-19 generalize HeaderStore loader — fixed checkpoint as INTERIOR anchor)

    Prior pin: ed6b167ad33cc07b9d474ec13192c84a1f3f019e
    (2026-05-16 plugin spec STANDALONE design).

Re-sync 2026-05-19 (deliberate, reviewed): the ONLY mirror file that
changed vs the prior pin is `headerStore.ts` — its `bootstrap()` was
generalized so the compiled baked checkpoint is a FIXED *interior*
trust anchor and the asset TOP may sit at/above `CHECKPOINT_HEIGHT`
(the static window can be re-baked forward out-of-band while the anchor
never moves). Strict generalization: top == checkpoint behaves exactly
as before. All other mirror files
({verifier,otsWalk,leaf,primitives,headerValidator,headerWindowFile,
constants}.ts + generated/bakedCheckpoint.ts) are byte-IDENTICAL to the
prior pin (verified by diff) — in particular `bakedCheckpoint.ts` still
pins checkpoint 949534, so the fixed trust anchor is unchanged.

Never edited here. The standalone plugin reuses this exact trust-bearing
code (do not re-implement OTS logic). `asset/header-window-949534.bin`
is a matching header window that CONTAINS checkpoint 949534 (its top
may be ≥ 949534 once the auto-advance re-bake is in effect).

Re-sync (deliberate, reviewed — like bumping STRFRY_PIN): re-copy these
files from the chosen upstream commit, update this SHA, re-run plugin
tests. constants.ts uses `import.meta.env?.VITE_OTS_HEADER_SOURCES`
(optional-chained ⇒ undefined under Node = no header sources, which is
correct: the plugin verifies offline against the static window only).

## License

The upstream from which this verbatim mirror was taken is a separate
project authored by the same copyright holder as this repository
(see [NOTICE.md](../../NOTICE.md)) and is independently available
under its own terms. The copyright holder has licensed the verbatim
mirror, as included in this repository and as distributed with this
repository, under the GNU General Public License, version 3 or any
later version, consistent with the rest of this repository. See the
top-level [LICENSE](../../LICENSE) and [NOTICE.md](../../NOTICE.md).
