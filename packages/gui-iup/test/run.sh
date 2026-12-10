#!/bin/sh
# Run the @onde/gui-iup test suite (unit, loop integration, and tuckbox plugin E2E).
set -eu

here=$(cd "$(dirname "$0")" && pwd)
pkg_root=$(cd "$here/.." && pwd)
repo_root=$(cd "$pkg_root/../.." && pwd)
onde_bin=${ONDE:-$repo_root/target/release/onde}

if [ ! -x "$onde_bin" ]; then
    echo "run.sh: onde binary not found at $onde_bin (build with 'cargo build --release -p ln-cli' or set ONDE=)" >&2
    exit 2
fi

if [ ! -f "$pkg_root/lib/libonde_gui.dylib" ]; then
    "$pkg_root/scripts/build.sh"
fi

echo "==> @onde/gui-iup unit tests"
"$onde_bin" "$here/unit.test.js"

echo "==> @onde/gui-iup declarative & factory tests"
"$onde_bin" "$here/declarative.test.js"

echo "==> @onde/gui-iup loop integration tests"
"$onde_bin" "$here/loop.test.js"

echo "==> @onde/gui-iup CSS & reactive style tests"
"$onde_bin" "$here/css.test.js"

echo "==> @onde/gui-iup canvas, theme & surface tests"
"$onde_bin" "$here/surface.test.js"

echo "==> @onde/gui-iup tuckbox plugin E2E tests"
ONDE="$onde_bin" "$onde_bin" "$here/e2e-tuckbox.test.js"
