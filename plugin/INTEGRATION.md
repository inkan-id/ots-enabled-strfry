# Optional Whitelist Composition

The OTS write-policy plugin is designed to run standalone on a relay with no
whitelist. Its safety comes from its own kind fast path, bounded OTS validation,
monotone side-index updates, and fail-closed handling for malformed kind `31045`
events.

strfry has one `relay.writePolicy.plugin` slot. Operators who already run a
write-policy access-control plugin can compose that gate before the OTS logic
instead of trying to configure two plugins.

## Standalone Path

For the generic public release, leave `OTS_WHITELIST_PATH` unset:

```text
event line -> OTS plugin
  if kind != 31045: accept
  if kind == 31045: verify proof and update side index or reject
```

This is the default documented path.

## Whitelist Path

When `OTS_WHITELIST_PATH` is set, `src/main.ts` injects an optional pre-gate:

```text
event line -> whitelist gate -> OTS plugin
```

The whitelist file format is:

```json
{
  "allowedPubkeys": [
    "<64-hex-pubkey>"
  ]
}
```

If the whitelist file is missing or invalid, the pre-gate fails closed. Removing
the pre-gate does not change the OTS validation rules; it only changes who is
allowed to submit events before those rules run.
