# ots-enabled-strfry

`ots-enabled-strfry` is a reference implementation of an OTS-aware
Nostr relay built on top of [hoytech/strfry](https://github.com/hoytech/strfry).

It accepts and verifies OTS proof-carrier events, keeps canonical Nostr
events unchanged at rest, maintains a compact side index, and adds derived
timestamp status to outbound REQ responses when a matching proof exists.

It is not an upstream strfry release, and kind `31045` is a concrete proposed
OTS proof carrier event shape rather than a finalized Nostr standard.

## What Changes

The relay has two cooperating pieces:

- a small C++ patch set applied to a pinned upstream strfry source tree;
- a Node write-policy plugin that validates kind `31045` OTS proof events and
  writes side-index records used by the read-side splice.

Canonical event storage stays vanilla: normal events and kind `31045` proof
events are stored as ordinary Nostr events. The extra `ots` object is added
only when serving selected events to REQ clients.

The upstream strfry source is vendored under `vendor/strfry` at the commit in
`STRFRY_PIN`. Every local strfry change is kept as a unified diff in `patches/`
and applied to a build-time copy by `build/build.sh`.

## Current Proof Shape

The current relay requires only the verification core from a kind `31045`
event:

```json
{
  "kind": 31045,
  "tags": [
    ["d", "<64-hex-reference-event-id>"],
    ["s", "<128-hex-reference-event-signature>"]
  ],
  "content": "<base64-encoded-ots-proof>"
}
```

Ordinary Nostr fields such as `id`, `pubkey`, `created_at`, and `sig` are still
present and validated by strfry. Height, timestamp, status, calendar, `b`, and
`t` tags may be useful metadata, but they are not required by the current relay
implementation.

## Full event shape (typical)

A real-world kind `31045` proof event in production typically carries a handful
of optional indexing/display tags around the verification core. A complete
example:

```json
{
  "kind": 31045,
  "id": "0000000000000000000000000000000000000000000000000000000000000001",
  "pubkey": "0000000000000000000000000000000000000000000000000000000000000002",
  "created_at": 1700000000,
  "tags": [
    ["d", "0000000000000000000000000000000000000000000000000000000000000003"],
    ["p", "0000000000000000000000000000000000000000000000000000000000000002"],
    ["s", "00000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000004"],
    ["b", "900000"],
    ["t", "1700000000"],
    ["alt", "Complete Bitcoin Timestamp"]
  ],
  "content": "<base64-encoded-ots-proof>",
  "sig": "00000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000005"
}
```

Tag roles:

- **`d`** — referenced event id (64-hex). Doubles as the NIP-33
  parameterized-replaceable identifier and as the relay's side-index key.
  **Required by the relay.**
- **`s`** — referenced event signature (128-hex). **Required by the relay**
  (binds the proof to a specific signed event, not just an id).
- **`p`** — pubkey associated with the referenced event (typically the signer
  of the referenced event). Useful for client-side discovery filters; not
  consulted by the relay's verifier.
- **`b`** — Bitcoin block height of the earliest matched attestation in the
  proof. The verifier derives this from the proof itself; the tag is
  convenience metadata for indexers, UIs, or operators who want to filter
  without re-parsing the proof. Also accepts the literal string
  `"not_yet_available"` when the proof has not yet been anchored on Bitcoin.
- **`t`** — Bitcoin block time of that attestation (unix seconds). Same status
  as `b`: derived from the proof; the tag is optional display/indexing
  metadata. Also accepts the literal `"not_yet_available"` for the same
  pending-attestation case.
- **`alt`** — human-readable alt text per NIP-31, for Nostr clients that don't
  understand kind 31045.

The relay verifies only `d`, `s`, `content` (the base64 OTS proof), and the
standard Nostr event structure (`id`, `pubkey`, `created_at`, `sig`). All
other tags are optional metadata that the relay ignores at verification
time — but that clients, indexers, and operators may find useful for display
and filtering.

## Source-First Policy

The repository is source-first:

- `plugin/dist/` is generated local build output and is not the source of truth;
- `build/workspace/` is generated local strfry build output and is not
  distributable source;
- release archives may include prebuilt artifacts later, but reviewers should
  be able to reproduce them from the tracked source, pin, and patches.

## Build

Build the plugin bundle:

```sh
cd plugin
npm install
npm run build
```

Build patched strfry from the vendored source:

```sh
cd build
./build.sh
../build/workspace/strfry/strfry --version
```

Expected version suffix:

```text
+ots
```

The strfry build is offline after dependencies are installed. See
`build/README.md` for Ubuntu package requirements.

## Test

Run plugin tests:

```sh
cd plugin
npm test
```

Run the loopback e2e harness after building both the plugin and patched strfry:

```sh
cd plugin/test/e2e
./run.sh
```

The e2e harness expects the local checkout layout and a working patched strfry
binary at `build/workspace/strfry/strfry`.

Run the full source-first release smoke test when system strfry build
dependencies are installed:

```sh
scripts/release-smoke.sh
```

## Operator Layout

The generic examples use this system layout:

```text
/opt/ots-enabled-strfry/
  bin/strfry
  config/strfry.conf
  plugins/ots-write-policy.mjs
  plugins/advance-window.mjs
  scripts/ots-advance.sh
  scripts/ots-reindex-recent.sh
  ots/asset/
  ots/index/
  data/
```

Required plugin environment:

- `OTS_ASSET_DIR`: directory containing the committed header-window asset;
- `OTS_INDEX_DIR`: writable side-index directory shared with the C++ read
  splice;
- `OTS_HEADER_SOURCES`: HTTP API bases used by the advance job;
- `OTS_WHITELIST_PATH`: optional access-control wrapper input. Leave unset for
  the generic no-whitelist OTS plugin path.

Public examples live in:

- `config/strfry.example.conf`
- `deploy/ots-enabled-strfry.service`
- `deploy/ots-advance.service`
- `deploy/ots-advance.timer`
- `deploy/ots-reindex.service`
- `deploy/ots-reindex.timer`
- `deploy/nginx.example.conf`

## Layout

| path | purpose |
|---|---|
| `STRFRY_PIN` | exact upstream strfry commit used for this build |
| `STRFRY_VERSION` | deterministic patched-relay version string |
| `vendor/strfry/` | vendored upstream source at `STRFRY_PIN` |
| `patches/` | local strfry patches, applied in lexical order |
| `plugin/` | OTS write-policy plugin source, tests, and bundled build target |
| `build/` | offline patched-strfry build script |
| `config/` | generic config example |
| `deploy/` | generic systemd/nginx examples and helper scripts |

## Caveats

- Kind `31045` and the outbound `ots` object are implementation proposals, not
  finalized Nostr standards.
- Open no-whitelist public relays should add operator-specific rate limits,
  proof-size controls, and abuse handling.
- `pending-storemiss` proof events are accepted for later re-evaluation but are
  not spliced to clients until they become safe to present.
- Operators must run the header advance and recent reindex jobs if they want
  accepted pending proofs to recover automatically.

## License

This repository is licensed under the GNU General Public License,
version 3 or any later version. See [LICENSE](LICENSE) for the full
text.

The repository distributes a patched derivative of
[hoytech/strfry](https://github.com/hoytech/strfry), which is itself
GPLv3. Because of GPLv3's copyleft, the entire repository is GPLv3.
See [NOTICE.md](NOTICE.md) for the copyright, attribution, and
redistribution details, and [CHANGES.md](CHANGES.md) for a summary of
what this repository changes relative to upstream strfry.
