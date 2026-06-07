# Config

Public operators should start from:

```text
strfry.example.conf
```

That file uses neutral paths under `/opt/ots-enabled-strfry` and points
`relay.writePolicy.plugin` at the generated OTS plugin bundle.

## Required OTS Wiring

The write-policy plugin command must set:

- `OTS_ASSET_DIR`: header-window asset directory;
- `OTS_INDEX_DIR`: writable side-index directory.

The patched strfry process itself also needs `OTS_INDEX_DIR` in its environment
so the C++ read-side splice can read the same side-index directory.

For a no-whitelist deployment, leave `OTS_WHITELIST_PATH` unset. If an operator
wants a local whitelist, set `OTS_WHITELIST_PATH` to a JSON file accepted by
`plugin/src/whitelistGate.ts`.
