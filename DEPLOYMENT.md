# Deployment Guide

This guide describes a generic source-first deployment of
`ots-enabled-strfry`. It is not an upstream strfry release.

## Build Artifacts

From a clean checkout, build:

```sh
cd plugin
npm install
npm run build

cd ../build
./build.sh
```

These two build steps produce three artifacts locally. NONE of them are
committed to the repository; every operator builds them from the tracked
source, pin, and patches:

- `build/workspace/strfry/strfry` — patched strfry binary;
- `plugin/dist/ots-write-policy.mjs` — write-policy plugin bundle;
- `plugin/dist/advance-window.mjs` — header-window advance job bundle.

The directories that hold them (`build/workspace/`, `build/.fetch-workspace/`,
`plugin/dist/`) are intentionally git-ignored. Re-running the two build steps
above from a clean checkout deterministically reproduces all three artifacts.

## Suggested System Layout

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

Install sketch:

```sh
sudo install -d /opt/ots-enabled-strfry/bin
sudo install -d /opt/ots-enabled-strfry/config
sudo install -d /opt/ots-enabled-strfry/plugins
sudo install -d /opt/ots-enabled-strfry/scripts
sudo install -d /opt/ots-enabled-strfry/ots/asset
sudo install -d /opt/ots-enabled-strfry/ots/index
sudo install -d /opt/ots-enabled-strfry/data

sudo install -m0755 build/workspace/strfry/strfry /opt/ots-enabled-strfry/bin/strfry
sudo install -m0644 config/strfry.example.conf /opt/ots-enabled-strfry/config/strfry.conf
sudo install -m0644 plugin/dist/ots-write-policy.mjs /opt/ots-enabled-strfry/plugins/ots-write-policy.mjs
sudo install -m0644 plugin/dist/advance-window.mjs /opt/ots-enabled-strfry/plugins/advance-window.mjs
sudo install -m0644 plugin/asset/*.bin /opt/ots-enabled-strfry/ots/asset/
sudo install -m0755 deploy/ots-advance.sh /opt/ots-enabled-strfry/scripts/ots-advance.sh
sudo install -m0755 deploy/ots-reindex-recent.sh /opt/ots-enabled-strfry/scripts/ots-reindex-recent.sh
```

Create a dedicated `strfry` user/group or adjust the example services to match
your local service user.

## Required Wiring

The write-policy plugin needs:

- `OTS_ASSET_DIR`
- `OTS_INDEX_DIR`

Patched strfry itself also needs `OTS_INDEX_DIR` in the service environment so
the C++ read-side splice can read the same side-index directory.

The generic service example sets:

```text
Environment=OTS_INDEX_DIR=/opt/ots-enabled-strfry/ots/index
```

The generic config example sets the plugin command:

```text
OTS_ASSET_DIR=/opt/ots-enabled-strfry/ots/asset OTS_INDEX_DIR=/opt/ots-enabled-strfry/ots/index exec /usr/bin/node /opt/ots-enabled-strfry/plugins/ots-write-policy.mjs
```

Leave `OTS_WHITELIST_PATH` unset for the generic no-whitelist plugin path.

## Services

Generic examples:

```sh
sudo install -m0644 deploy/ots-enabled-strfry.service /etc/systemd/system/
sudo install -m0644 deploy/ots-advance.service /etc/systemd/system/
sudo install -m0644 deploy/ots-advance.timer /etc/systemd/system/
sudo install -m0644 deploy/ots-reindex.service /etc/systemd/system/
sudo install -m0644 deploy/ots-reindex.timer /etc/systemd/system/

sudo systemctl daemon-reload
sudo systemctl enable --now ots-enabled-strfry.service
sudo systemctl enable --now ots-advance.timer ots-reindex.timer
```

The advance job keeps the local Bitcoin header window fresh. The recent reindex
job re-feeds recent kind `31045` events so `pending-storemiss` records can
become `complete` once headers catch up.

## Verification

Check the patched binary:

```sh
/opt/ots-enabled-strfry/bin/strfry --version
```

Expected version suffix:

```text
+ots
```

Check that the patched source used to build the binary contains the
`pending-storemiss` safety guard:

```sh
grep -c 'state == 2' build/workspace/strfry/src/OtsCompose.h
```

Expected count:

```text
1
```

Run plugin tests before deployment:

```sh
cd plugin
npm test
```

Run the loopback e2e harness when local build dependencies and the patched
binary are available:

```sh
cd plugin/test/e2e
./run.sh
```

## Operations Notes

- Read-side failures are fail-open: if the side index is missing or malformed,
  normal events are served unmodified.
- Write-side malformed kind `31045` events are fail-closed.
- `pending-storemiss` records are stored for recovery but hidden from clients.
- The relay stores accepted kind `31045` proof events in strfry's normal event
  database; operators should plan retention and disk usage accordingly.
- Open public deployments should add rate limits, proof-size controls, and abuse
  monitoring suited to their environment.

## Release Artifacts

A Git repository is the canonical public artifact. Source tarballs or prebuilt
bundles can be attached to tagged releases later, but they should not replace
the source-first review path.
