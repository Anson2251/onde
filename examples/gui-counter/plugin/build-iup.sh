#!/bin/sh
# Build the IUP dylib this plugin loads.
#
# Upstream is gen2brain/iup-go at a pinned commit: it is the tree that carries the finished Cocoa
# driver (see docs/research/iup-gui-plugin.md §2). Pinning the commit is the minimum this needs:
# the dylib is part of the plugin's behavior, not something to rebuild from a moving branch.
set -eu

root=$(cd "$(dirname "$0")" && pwd)
commit=${IUP_COMMIT:-f510b348f2669f2589b21b229508dd52f2a8072f}
src=${IUP_SRC:-$root/.build/iup-go}
archs=${ARCHS:-$(uname -m)}

if [ "$(uname -s)" != "Darwin" ]; then
    echo "this script builds the Cocoa driver; other platforms need their own backend" >&2
    exit 1
fi

if [ ! -f "$src/iup/external/CMakeLists.txt" ]; then
    echo "fetching gen2brain/iup-go@$commit into $src"
    mkdir -p "$(dirname "$src")"
    git init -q "$src"
    git -C "$src" remote add origin https://github.com/gen2brain/iup-go 2>/dev/null || true
    git -C "$src" fetch -q --depth 1 origin "$commit"
    git -C "$src" checkout -q FETCH_HEAD
fi

# Local patches on top of the pinned commit. Idempotent: a reversed check means already applied.
for patch in "$root"/patches/*.patch; do
    [ -e "$patch" ] || continue
    if git -C "$src" apply --reverse --check "$patch" 2>/dev/null; then
        echo "already applied: $(basename "$patch")"
    else
        git -C "$src" apply "$patch"
        echo "applied: $(basename "$patch")"
    fi
done

cmake -S "$src/iup/external" -B "$src/iup/external/build" \
    -DIUP_BACKEND=cocoa \
    -DBUILD_SHARED_LIBS=ON \
    -DCMAKE_BUILD_TYPE=Release \
    -DCMAKE_OSX_ARCHITECTURES="$archs"

cmake --build "$src/iup/external/build" -j"$(sysctl -n hw.ncpu)"

mkdir -p "$root/lib"
# The shim records @rpath/libiup.4.dylib, so the plugin keeps that exact name: JavaScript must load
# the same path the shim resolves, or dyld builds two IUP images with two sets of globals.
cp "$src/iup/external/build/libiup.4.1.0.dylib" "$root/lib/libiup.4.dylib"

echo "building the shim"
# Link the exact file, not -liup: a stale libiup.dylib beside it would shadow the patched one and
# the failure would be an undefined symbol at the very end of the build.
clang -shared -fPIC -O2 -o "$root/lib/libgui.dylib" \
    "$root/shim/gui_shim.c" "$root/shim/gui_wait.m" \
    -I"$src/iup/external/include" \
    "$root/lib/libiup.4.dylib" \
    -framework Cocoa -framework CoreFoundation \
    -Wl,-rpath,@loader_path

echo "built $root/lib/libiup.4.dylib and $root/lib/libgui.dylib ($archs)"
