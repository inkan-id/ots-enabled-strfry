# OTS Write-Policy Plugin

This directory contains the Node write-policy plugin used by
`ots-enabled-strfry`.

The plugin is the write-side half of the implementation:

- accepts ordinary non-31045 events by fast path;
- validates kind `31045` OTS proof-carrier events;
- writes the best known OTS status for each referenced event into a compact
  file side index;
- optionally runs an operator-provided whitelist gate before OTS validation.

The C++ read-side patch consumes the same side-index directory through
`OTS_INDEX_DIR` and adds the derived `ots` object to outbound REQ responses.

## Build

The bundled plugin artifacts are NOT committed to this repository. Each
operator builds them locally from the tracked TypeScript source:

```sh
npm install
npm run build
```

This produces:

- `dist/ots-write-policy.mjs` — the write-policy bundle invoked by
  `relay.writePolicy.plugin` in strfry's config;
- `dist/advance-window.mjs` — the header-window advance job used by
  the `ots-advance` systemd timer.

`dist/` is generated build output and is intentionally ignored by git. The
tracked TypeScript sources under `src/` and `ots-core/` are the canonical
source of truth.

## Test

```sh
npm test
```

The test script uses `esbuild` to bundle the TypeScript test files into a
temporary directory and then runs them with Node.

## Runtime

The write-policy plugin is invoked by strfry through `relay.writePolicy.plugin`
in `strfry.conf`. A generic command looks like:

```text
OTS_ASSET_DIR=/opt/ots-enabled-strfry/ots/asset OTS_INDEX_DIR=/opt/ots-enabled-strfry/ots/index exec /usr/bin/node /opt/ots-enabled-strfry/plugins/ots-write-policy.mjs
```

Required environment:

- `OTS_ASSET_DIR`: directory containing the header-window asset;
- `OTS_INDEX_DIR`: writable side-index directory shared with patched strfry.

Optional environment:

- `OTS_WHITELIST_PATH`: JSON whitelist file for deployments that want a local
  access-control gate before OTS validation.

The relay host needs Node and the generated bundles. The side index is plain
files; there is no runtime LMDB/native Node dependency for the plugin.

## Source Layout

| path | purpose |
|---|---|
| `src/core.ts` | pure write-policy decision logic |
| `src/main.ts` | stdin/stdout strfry plugin entrypoint |
| `src/fileSideIndex.ts` | sharded 49-byte side-index records |
| `src/sideIndexCodec.ts` | side-index binary codec |
| `src/advanceWindow.ts` | header-window advance job |
| `src/headerStoreNode.ts` | Node wrapper for the local header store |
| `src/whitelistGate.ts` | optional access-control pre-gate |
| `ots-core/` | copied OTS verifier/header-store core with provenance |
| `asset/` | committed header-window asset used to bootstrap verification |
| `test/` | unit, codec, side-index, composition, and smoke tests |

## Side-Index States

The side index stores one best record per referenced event id:

- `complete`: proof verified against the local Bitcoin header window;
- `pending-calendar`: proof appears to need calendar completion;
- `pending-storemiss`: proof has a Bitcoin attestation that is ahead of the
  relay's current local header window.

Ranking is:

```text
complete > pending-storemiss > pending-calendar
```

`pending-storemiss` records are accepted so they can recover later after the
header window advances, but the C++ splice deliberately hides them from clients
until they become safe to present.
