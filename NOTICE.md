# Notice

This repository (`ots-enabled-strfry`) is a derivative work of
`hoytech/strfry`, distributed under the GNU General Public License,
version 3 (GPLv3). See [LICENSE](LICENSE) for the full text.

## Upstream strfry

`vendor/strfry/` contains an unmodified copy of upstream strfry at the
commit identified in [STRFRY_PIN](STRFRY_PIN). Upstream strfry is
licensed under GPLv3; its own license file is preserved verbatim at
[vendor/strfry/LICENSE](vendor/strfry/LICENSE). Upstream strfry retains
its own copyright; see the upstream repository at
https://github.com/hoytech/strfry.

Modifications applied to the strfry source are kept as unified diffs
under [patches/](patches/) and applied to a build-time copy by
`build/build.sh`. The vendored source itself is unmodified. See
[CHANGES.md](CHANGES.md) for a summary of what these patches do.

`vendor/strfry/external/negentropy/` similarly retains its own license
at [vendor/strfry/external/negentropy/LICENSE](vendor/strfry/external/negentropy/LICENSE).

## Code authored in this repository

The following directories contain code authored in this repository:

- `patches/` — strfry C++ patches.
- `plugin/src/` — write-policy plugin source.
- `plugin/test/` — plugin tests.
- `scripts/` — repository helper scripts.
- `build/`, `config/`, `deploy/`, top-level docs — supporting material.

Code authored in this repository is:

> Copyright (c) 2025–2026 The ots-enabled-strfry authors <contact@inkan.cc>.
> Licensed under the GNU General Public License, version 3 or any later
> version. See [LICENSE](LICENSE).

## Vendored OTS verifier

`plugin/ots-core/` contains a verbatim mirror of an OTS verifier
authored separately by the same copyright holder, pinned by commit SHA
in [plugin/ots-core/PROVENANCE.md](plugin/ots-core/PROVENANCE.md). The
copyright holder hereby licenses this verbatim mirror, as included in
this repository and as distributed with this repository, under the
GNU General Public License, version 3 or any later version. The
upstream code is independently available under its own terms and is
not relicensed by the inclusion here.

> Copyright (c) 2025–2026 The ots-enabled-strfry authors <contact@inkan.cc>.
> Licensed under the GNU General Public License, version 3 or any later
> version, as included in this repository.

## Why GPLv3 for the whole repository

Because this repository distributes a patched derivative of GPLv3
strfry, GPLv3's copyleft requires the combined distributed work to be
licensed under GPLv3 (or a compatible license). The repository
therefore licenses the strfry derivative, the write-policy plugin,
the vendored OTS verifier (as included here), and all supporting
material under GPLv3.

## How to comply when redistributing

If you redistribute this repository or any binary built from it, you
must:

1. Preserve the copyright notices and this NOTICE file.
2. Distribute the corresponding source code (this repository or an
   equivalent), or provide a written offer to do so, as required by
   GPLv3 §6.
3. Carry forward GPLv3 to any further derivative.
4. Indicate prominently that modifications have been made if you
   modify the source (GPLv3 §5(a)). The existing patches under
   `patches/` and the additions under `plugin/`, `config/`, and
   `deploy/` constitute the modifications made by this repository
   relative to upstream strfry; see [CHANGES.md](CHANGES.md) for a
   summary.
