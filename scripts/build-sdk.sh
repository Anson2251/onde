#!/usr/bin/env bash
# Build the SDK bundle for this machine.
#
# One directory per cell, flat because that is the layout `ondec build --sdk <dir>` and
# `ondec sdk verify --sdk <dir>` read:
#
#   dist/sdk/<version>/<tuple>/onde
#                              /ondec
#                              /onde.h
#                              /libonde-<tuple>.a
#                              /SHA256SUMS
#
# `onde` and `ondec` live inside the bundle: a cell is released as one directory, not as a runtime
# artifact plus a separate SDK artifact. `--zip` also writes the release archive
# `dist/bundle/onde-bundle-<version>-<tuple>.zip`, which unpacks to a single directory of the same
# name. The release job runs the same steps per cell (with the right `--target` and compiler); this
# script is the host cell, for development and for a local SDK without a published release.
#
# The archive is named after the host tuple, which `ondec sdk path` already computes — asking the
# tool keeps the mapping in one place instead of duplicating it in shell.
set -euo pipefail
cd "$(dirname "$0")/.."

zip=0
case "${1:-}" in
    --zip) zip=1 ;;
    "") ;;
    *) echo "usage: $0 [--zip]" >&2; exit 2 ;;
esac

version=$(sed -n 's/^version = "\(.*\)"/\1/p' crates/ondec/Cargo.toml | head -1)
: "${version:?cannot read the version from crates/ondec/Cargo.toml}"

echo "== building the bundle (release: the runtime, the tool and the archive as shipped)"
# Three invocations on purpose. Cargo unifies features per invocation, so building `ln-embed` in the
# same command as `ln-cli` would compile `ln-runtime` with ln-cli's default features (TLS, crypto,
# sqlite, zlib) and put that into the archive — a bigger SDK whose extra system libraries `ondec`
# does not link. The archive is whatever `ln-embed` asks for, and nothing else.
cargo build --locked --release -p ln-cli
cargo build --locked --release -p ondec
cargo build --locked --release -p ln-embed

tuple=$(target/release/ondec sdk path | xargs basename)
out="dist/sdk/$version/$tuple"
rm -rf "$out"
mkdir -p "$out"

cp target/release/onde "$out/onde"
cp target/release/ondec "$out/ondec"
cp crates/ln-embed/include/onde.h "$out/onde.h"
cp target/release/libonde.a "$out/libonde-$tuple.a"

# The checksum file is release metadata, not part of the SDK; `ondec sdk install` verifies it after
# a download, and a local build should have one too so the two paths look alike. `sdk verify` looks
# entries up by name, so the two binaries can be listed alongside the header and the archive.
sums() {
    if command -v shasum >/dev/null 2>&1; then
        shasum -a 256 "$@"
    else
        sha256sum "$@"
    fi
}
(cd "$out" && sums onde ondec onde.h "libonde-$tuple.a" > SHA256SUMS)

echo "== verifying the bundle's checksums and engine identity"
target/release/ondec sdk verify --sdk "$out"

if [ "$zip" = 1 ]; then
    name="onde-bundle-$version-$tuple"
    mkdir -p dist/bundle
    rm -rf "dist/bundle/$name" "dist/bundle/$name.zip"
    cp -R "$out" "dist/bundle/$name"
    (cd dist/bundle && zip -qr "$name.zip" "$name")
    rm -rf "dist/bundle/$name"
    echo
    echo "Bundle archive: dist/bundle/$name.zip"
    echo "  unzips to $name/"
fi

echo
echo "SDK bundle ready: $out"
echo "  ondec build app.js --sdk $out -o app"
