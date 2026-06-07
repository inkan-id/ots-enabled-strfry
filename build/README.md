# Patched Strfry Build

`build.sh` performs an offline build of patched strfry:

```text
copy ../vendor/strfry -> apply ../patches/*.patch -> make
```

The script does not fetch from git and does not run `make setup-golpe`.
Submodule source is already vendored in `vendor/strfry`.

Output:

```text
build/workspace/strfry/strfry
```

`build/workspace/` is generated local build output and should not be committed
or treated as distributable source.

## System Dependencies

Ubuntu 24.04 package set:

```sh
sudo apt-get install -y build-essential g++ make perl pkg-config \
  libssl-dev zlib1g-dev liblmdb-dev libsecp256k1-dev libzstd-dev \
  libflatbuffers-dev flatbuffers-compiler
```

`flatbuffers-compiler` provides `flatc`, which is required by strfry's golpe
code generation.

## Build

```sh
cd build
./build.sh
./workspace/strfry/strfry --version
```

The version is read from `../STRFRY_VERSION` and injected through the
`APP_GIT_VERSION` environment path enabled by `patches/0001`.

Current expected suffix:

```text
+ots
```

## Patch Safety Checks

After a build, check that the read-side splice patch was actually applied:

```sh
test -f workspace/strfry/src/OtsCompose.h
grep -c 'state == 2' workspace/strfry/src/OtsCompose.h
```

Expected count:

```text
1
```

That guard prevents `pending-storemiss` records from being presented to clients
before they are safe to expose.

## Moving The Pin

Do not auto-track upstream `master`. Moving to a new strfry commit requires a
deliberate re-vendor and patch regeneration pass. See `../UPGRADE.md`.
