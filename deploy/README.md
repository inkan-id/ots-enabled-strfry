# Deploy Examples

This directory contains generic operator examples for installing
`ots-enabled-strfry` under:

```text
/opt/ots-enabled-strfry
```

Public examples:

- `ots-enabled-strfry.service`: patched strfry relay service;
- `ots-advance.service` / `ots-advance.timer`: header-window maintenance;
- `ots-reindex.service` / `ots-reindex.timer`: bounded recent kind-31045
  reindexing;
- `nginx.example.conf`: reverse-proxy example;
- `ots-advance.sh` and `ots-reindex-recent.sh`: helper scripts used by the
  systemd services.

## Install Sketch

After building:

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

Then adapt the config, install the systemd examples under `/etc/systemd/system`,
and enable the relay plus timers.

Open public relays should add local rate limits and abuse controls appropriate
to their environment.
