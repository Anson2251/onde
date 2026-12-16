#!/bin/sh
# Stage and pack @onde/litehtml into an onde-plugin/1 .tar.zst archive with tuckbox.
#
# Usage:
#   ./packages/litehtml/scripts/pack.sh [--build] [--out PATH]
set -eu

pkg_root=$(cd "$(dirname "$0")/.." && pwd)
repo_root=$(cd "$pkg_root/../.." && pwd)
onde_bin=${ONDE:-$repo_root/target/release/onde}
tuckbox_bin="$repo_root/tuckbox/bin/tuckbox.js"

do_build=0
out_path=""

while [ $# -gt 0 ]; do
    case "$1" in
        --build)
            do_build=1
            shift
            ;;
        --out)
            out_path="$2"
            shift 2
            ;;
        *)
            echo "usage: pack.sh [--build] [--out PATH]" >&2
            exit 2
            ;;
    esac
done

host_os=$(uname -s)
host_arch=$(uname -m)

case "$host_os:$host_arch" in
    Darwin:arm64)
        target="aarch64-apple-darwin"
        dylib_rel="lib/libonde_litehtml.dylib"
        ;;
    Darwin:x86_64)
        target="x86_64-apple-darwin"
        dylib_rel="lib/libonde_litehtml.dylib"
        ;;
    Linux:x86_64)
        target="x86_64-unknown-linux-gnu"
        dylib_rel="lib/libonde_litehtml.so"
        ;;
    *)
        echo "pack.sh: unsupported host $host_os/$host_arch" >&2
        exit 1
        ;;
esac

if [ "$do_build" -eq 1 ] || [ ! -f "$pkg_root/$dylib_rel" ]; then
    "$pkg_root/scripts/build.sh"
fi

version=$(sed -n 's/^[[:space:]]*"version":[[:space:]]*"\([^"]*\)".*/\1/p' "$pkg_root/package.json" | head -n 1)
if [ -z "$version" ]; then
    echo "pack.sh: could not read version from $pkg_root/package.json" >&2
    exit 1
fi

if [ -z "$out_path" ]; then
    mkdir -p "$repo_root/dist/plugins"
    out_path="$repo_root/dist/plugins/onde-litehtml-${version}-${target}.tar.zst"
else
    mkdir -p "$(dirname "$out_path")"
fi

stage=$(mktemp -d)
trap 'rm -rf "$stage"' EXIT

mkdir -p "$stage/lib"
cp "$pkg_root/package.json" "$stage/package.json"
cp "$pkg_root/LICENSE" "$stage/LICENSE"
cp "$pkg_root/LICENSE-THIRD-PARTY" "$stage/LICENSE-THIRD-PARTY"
cp "$pkg_root/index.js" "$stage/index.js"
cp "$pkg_root/index.d.ts" "$stage/index.d.ts"
cp "$pkg_root/master.css" "$stage/master.css"
cp "$pkg_root/lib/binding.js" "$stage/lib/binding.js"
cp "$pkg_root/lib/png.js" "$stage/lib/png.js"
cp "$pkg_root/$dylib_rel" "$stage/$dylib_rel"

if [ -f "$pkg_root/README.md" ]; then
    cp "$pkg_root/README.md" "$stage/README.md"
fi

cat > "$stage/onde.plugin.json" <<EOF
{
  "format": "onde-plugin/1",
  "name": "@onde/litehtml",
  "version": "$version",
  "target": "$target",
  "engines": {
    "onde": ">=0.1.0"
  },
  "artifacts": {
    "native": {
      "dylib": "$dylib_rel"
    }
  }
}
EOF

if [ -x "$onde_bin" ]; then
    runner="$onde_bin"
elif command -v node >/dev/null 2>&1; then
    runner="node"
else
    echo "pack.sh: neither $onde_bin nor node is available to run tuckbox" >&2
    exit 1
fi

"$runner" "$tuckbox_bin" plugin pack "$stage" --out "$out_path"
