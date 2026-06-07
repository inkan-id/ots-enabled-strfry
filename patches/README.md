# Patches

Patches are applied in lexical order by `build/build.sh` onto a copy of the
pinned vendored source at `vendor/strfry`.

The vendored source is not edited in place. Every local strfry change belongs in
this directory as a unified diff.

## Current Patch Set

`0001-build-version-from-env.patch`

- Changes `golpe/pre-build.pl` so `APP_GIT_VERSION` can supply a deterministic
  version string when building from a git-less vendored source tree.
- This is build plumbing only.

`0010-ots-read-splice.patch`

- Adds `src/OtsCompose.h`.
- Updates outbound REQ delivery paths so selected ordinary events can receive a
  derived `ots` object at read time.
- Reads 49-byte side-index records from `OTS_INDEX_DIR`.
- Looks up the winning kind `31045` proof event from strfry's own database.
- Leaves canonical stored event JSON unchanged.
- Fails open: missing env, missing files, malformed side-index records, missing
  proof events, and non-composable event kinds return the original event.
- Does not splice kind `31045` proof events.
- Hides side-index state byte `2` (`pending-storemiss`) from clients.

## Regenerating A Patch

Use a clean copy of the vendored source and diff against `vendor/strfry`:

```sh
cp -a vendor/strfry /tmp/strfry-work
# edit /tmp/strfry-work/...
diff -u --label a/<path> --label b/<path> \
  vendor/strfry/<path> /tmp/strfry-work/<path> \
  > patches/NNNN-description.patch
```

A failed patch apply in `build/build.sh` is a stop condition. Re-check the
upstream pin and regenerate the patch rather than forcing it.
