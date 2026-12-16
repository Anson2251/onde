#!/bin/sh
# Stage and pack @onde/gui-iup into an onde-plugin/1 .tar.zst archive using tuckbox.
#
# Usage:
#   ./packages/gui-iup/scripts/pack.sh [--build] [--out PATH]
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
        dylib_rel="lib/libonde_gui.dylib"
        ;;
    Darwin:x86_64)
        target="x86_64-apple-darwin"
        dylib_rel="lib/libonde_gui.dylib"
        ;;
    *)
        echo "pack.sh: unsupported host $host_os/$host_arch (macOS Phase 1 only)" >&2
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
    out_path="$repo_root/dist/plugins/onde-gui-iup-${version}-${target}.tar.zst"
else
    mkdir -p "$(dirname "$out_path")"
fi

stage=$(mktemp -d)
trap 'rm -rf "$stage"' EXIT

mkdir -p "$stage/lib"
cp "$pkg_root/package.json" "$stage/package.json"
cp "$pkg_root/LICENSE" "$stage/LICENSE"
cp "$pkg_root/index.js" "$stage/index.js"
cp "$pkg_root/index.d.ts" "$stage/index.d.ts"
cp "$pkg_root/lib/binding.js" "$stage/lib/binding.js"
cp "$pkg_root/lib/enums.js" "$stage/lib/enums.js"
cp "$pkg_root/lib/events.js" "$stage/lib/events.js"
cp "$pkg_root/lib/widgets.js" "$stage/lib/widgets.js"
cp "$pkg_root/lib/css.js" "$stage/lib/css.js"
cp "$pkg_root/lib/theme.js" "$stage/lib/theme.js"
cp "$pkg_root/lib/canvas.js" "$stage/lib/canvas.js"
cp "$pkg_root/lib/surface.js" "$stage/lib/surface.js"
cp "$pkg_root/lib/htmlview.js" "$stage/lib/htmlview.js"
cp "$pkg_root/lib/declarative.js" "$stage/lib/declarative.js"
cp "$pkg_root/lib/factory.js" "$stage/lib/factory.js"
cp "$pkg_root/$dylib_rel" "$stage/$dylib_rel"

cat > "$stage/onde.plugin.json" <<EOF
{
  "format": "onde-plugin/1",
  "name": "@onde/gui-iup",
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
