# vendor/strfry — pinned mirror of upstream strfry (DO NOT EDIT)

This directory is a **byte-for-byte mirror of upstream strfry at a
pinned commit**, with all submodules flattened in and every `.git`
removed. It is NOT our code and is never edited; local repository changes
are separate unified diffs in ../patches/ applied at build time.

- upstream:     https://github.com/hoytech/strfry.git
- pinned SHA:   e53d8decb36c23aa8d7ce02e7532d92d0fc9a19c
- git describe: 1.1.0-4-ge53d8de
- license:      GNU GPL v3 (see vendor/strfry/LICENSE) — we build/deploy
                a derivative; vendoring satisfies corresponding-source duty
- vendored:     2026-05-16T13:50:54Z (one-time fetch)

## Re-verification recipe

```
git clone https://github.com/hoytech/strfry.git /tmp/v && cd /tmp/v
git checkout e53d8decb36c23aa8d7ce02e7532d92d0fc9a19c && git submodule update --init --recursive
# then: diff -r against vendor/strfry/ (ignoring .git) — must be empty
```

## Pinned submodule SHAs (recursive, at vendor time)

```
 929c591b6c7a444bd106ee884c760568936dfef8 external/negentropy (remotes/origin/protov1-11-g929c591)
 4440cad898898b85de499dd5c49486b2b6d26d40 external/negentropy/test/cpp/hoytech-cpp (4440cad)
 d649a581d3cebfe7d8bd4d345bc2c1c4c2cc59a2 external/negentropy/test/cpp/lmdbxx (0.9.14.0-92-gd649a58)
 665df827aedbc239a91854360e531aed69eb4e15 golpe (665df82)
 9afe8a71920b9dadf309a503d734143e1ff78b3e golpe/external/PEGTL (3.2.2-18-g9afe8a71)
 ab8c38a2d00e58dd004fd71da7f0e70749993fc1 golpe/external/config (ab8c38a)
 d73d01389660084a8dbedd44eb674da57f26aba6 golpe/external/config/external/json (1.0.0-beta.13-17-gd73d0138)
 defd9045df3252a1f8427298a050589ff374085c golpe/external/config/external/json/external/PEGTL (3.2.2-12-gdefd9045)
 6f5de76970be94a6f1e4556d1716593100e285d2 golpe/external/docopt.cpp (v0.6.2-24-g6f5de76)
 2324c802314e4b48be38aaabd1df2610f515e337 golpe/external/hoytech-cpp (2324c80)
 d73d01389660084a8dbedd44eb674da57f26aba6 golpe/external/json (1.0.0-beta.13-17-gd73d0138)
 defd9045df3252a1f8427298a050589ff374085c golpe/external/json/external/PEGTL (3.2.2-12-gdefd9045)
 13851b3333a8840398ba0aa8b7d0febe661b08d5 golpe/external/lmdbxx (0.9.14.0-91-g13851b3)
 644f60dca77de3b0f718a03d370c8ebdf5f97968 golpe/external/loguru (v2.1.0-42-g644f60d)
 87ece91c6e4c457c5faac179dae6e11e2cd39b16 golpe/external/parallel-hashmap (v1.3.8-7-g87ece91)
 cebe0a567ccfa37a493f091e809a452ad3f9422b golpe/external/rasgueadb (heads/master)
 9a016f3f566f7d84f6404d58f01ae49b9fedb3cf golpe/external/session-token-cpp (9a016f3)
 05554eea58a15d461e3385507c1c3fd1bfd05fa3 golpe/external/templar (heads/master)
 fb7e8e60a7eb02f476b3b1785d810ac91cc685f2 golpe/external/uWebSockets (v0.14.8-33-gfb7e8e6)
```
