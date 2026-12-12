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

run_test() {
    name="$1"
    shift
    echo "==> @onde/gui-iup $name"
    if ! "$@"; then
        echo "gui-iup tests: FAILED ($name)" >&2
        exit 1
    fi
}

run_test "unit tests" "$onde_bin" "$here/unit.test.js"
run_test "declarative & factory tests" "$onde_bin" "$here/declarative.test.js"
run_test "detach box floating-window test" "$onde_bin" "$here/detach.test.js"
run_test "loop integration tests" "$onde_bin" "$here/loop.test.js"
run_test "CSS & reactive style tests" "$onde_bin" "$here/css.test.js"
run_test "canvas, theme & surface tests" "$onde_bin" "$here/surface.test.js"
run_test "tuckbox plugin E2E tests" env ONDE="$onde_bin" "$onde_bin" "$here/e2e-tuckbox.test.js"

echo "gui-iup tests: PASS"
