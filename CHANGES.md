# Changes Relative To Upstream strfry

This document summarizes the changes this repository (`ots-enabled-strfry`)
makes relative to the upstream `hoytech/strfry` source pinned in
[STRFRY_PIN](STRFRY_PIN). It exists to satisfy GPLv3 §5(a) (prominent
notice of modifications) and to give a reviewer a single starting place
for understanding the delta.

For full detail, the canonical record of every change is:

- `patches/` — unified diffs applied to the vendored strfry source at
  build time.
- `plugin/` — write-policy plugin (new files; not in upstream strfry).
- `config/` — generic config example (new file; not in upstream strfry).
- `deploy/` — generic systemd unit examples and helper scripts (new
  files; not in upstream strfry).
- `build/build.sh` — script that fetches the vendored upstream source
  and applies the patches.
- This repository's top-level documentation.

## Patches to strfry source

Applied in lexical order by `build/build.sh`:

1. **`patches/0001-build-version-from-env.patch`** — adjusts the build
   metadata script (`golpe/pre-build.pl`) so that a vendored,
   non-git-resident source tree can still receive a deterministic
   version string from the `APP_GIT_VERSION` environment variable.
   Build plumbing only; no behavioral effect on the running relay.

2. **`patches/0010-ots-read-splice.patch`** — adds a new file
   `src/OtsCompose.h` and applies surgical hunks to
   `src/RelayReqWorker.cpp` and `src/RelayReqMonitor.cpp`. On outbound
   REQ delivery, the patched relay consults a file-backed side index
   for each event id; if a verified OTS proof exists, the relay
   composes a small `"ots":{...}` object into the outbound JSON. The
   patch is read-side only: stored canonical event JSON is never
   mutated; negentropy / mesh sync / raw DB scan paths are not
   intentionally affected; kind-31045 proof events themselves are
   never recursively spliced; `pending-storemiss` state is never
   exposed to clients.

The total C++ delta against upstream is 185 lines across the two
patches, touching three source files (2 modified, 1 added).

## New components (not in upstream strfry)

- **`plugin/`** — Node write-policy plugin that strfry invokes via its
  existing `relay.writePolicy.plugin` mechanism. The plugin accepts
  incoming kind-31045 events, validates them as OTS proof carriers,
  classifies the verification verdict (`complete` / `pending-calendar` /
  `pending-storemiss`), and writes a tiny 49-byte side-index record per
  reference-event id. The plugin's OTS verifier is vendored under
  `plugin/ots-core/`; see `plugin/ots-core/PROVENANCE.md`.

- **`config/strfry.example.conf`** — generic strfry config example wired
  to invoke the plugin.

- **`deploy/`** — generic systemd unit examples for the relay and the
  two maintenance jobs (header-window advance + recent-event reindex),
  plus an example nginx reverse-proxy config and the shell wrappers the
  timers invoke.

## What is intentionally NOT changed

- Canonical at-rest event JSON in strfry's LMDB database is never
  mutated by anything in this repository. The `ots` object is added
  only when serving an event to a REQ subscriber.
- Negentropy / mesh sync / raw database scan / canonical export paths
  are not intentionally touched. A reviewer should verify this when
  reading `patches/0010-ots-read-splice.patch`.
- Kind-31045 proof events themselves do not receive an `ots` splice.
- `pending-storemiss` side-index state (state byte `2`) is never
  exposed to REQ clients.

## How to inspect the full delta

To see every change against vanilla strfry in one place:

```sh
git diff <vanilla-strfry-commit> -- patches/ plugin/ config/ deploy/ \
    build/build.sh build/README.md \
    config/README.md deploy/README.md plugin/README.md \
    plugin/INTEGRATION.md patches/README.md
```

…or simply read the two patch files plus `plugin/src/`.
