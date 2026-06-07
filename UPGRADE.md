# Upgrade Discipline

## The pin

`STRFRY_PIN` = `e53d8decb36c23aa8d7ce02e7532d92d0fc9a19c`

- upstream: `github.com/hoytech/strfry`
- `git describe`: `1.1.0-4-ge53d8de`
- commit: 2026-03-19, Doug Hoyte, "Enforce that a negentropy filter
  must be a single filter (not a group)"

Why this commit: it is a clean upstream commit and the current patch set applies
cleanly against it. Pinning here keeps the C++ read-side splice reviewable and
prevents accidental drift from upstream `master`.

## Version String

`STRFRY_VERSION` should identify the upstream base plus this OTS patch set.

Current public suffix:

```text
+ots
```

## Rule: NEVER auto-track upstream `master`

Do not build from a moving upstream branch for a public release. The build
always uses exactly `STRFRY_PIN`.

## Moving the pin (deliberate, reviewed)

When (and only when) there is a concrete reason to move (security fix,
needed feature):

1. Pick the new upstream SHA (prefer a release tag/commit, not a
   bleeding-edge HEAD).
2. **Re-vendor:** clone `hoytech/strfry`, `git checkout <newSHA>`,
   `git submodule update --init --recursive`, then replace
   `vendor/strfry/` with the flattened tree (every `.git` removed) and
   regenerate `vendor/PROVENANCE.md` (new SHA + submodule SHAs).
3. **Re-verify the strfry-source anchors** against the new `vendor/`: confirm
   the REQ delivery paths, negentropy/mesh emission split, write-policy plugin
   contract, and storage format are unchanged, or update the patches/docs.
4. Regenerate `patches/*.patch` against the new `vendor/` until
   `build/build.sh` applies them cleanly (a failed `patch` is the
   intended loud signal that re-verification is required). Update
   `STRFRY_PIN` and `STRFRY_VERSION`.
5. Re-run the relay test plan (see the specs' test sections).
6. Commit with the rationale, rebuild via `build/build.sh`, redeploy.

A failed patch apply or a moved anchor is a STOP — do not "force"
around it; that is exactly the divergence the pin prevents.
