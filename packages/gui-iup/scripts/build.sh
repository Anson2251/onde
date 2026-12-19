#!/bin/sh
# Build the single combined native library for @onde/gui-iup (ADR-0017).
#
# Fetches pinned gen2brain/iup-go (IUP 4.1.0, MIT), builds static libiup.a, and
# links it together with gui_shim.c and the host's gui_wait_<os> backend into
# one self-contained shared library (`lib/libonde_gui.dylib` on macOS).
set -eu

root=$(cd "$(dirname "$0")/.." && pwd)
commit=${IUP_COMMIT:-f510b348f2669f2589b21b229508dd52f2a8072f}
src=${IUP_SRC:-$root/.build/iup-go}
host_os=$(uname -s)

if [ "$host_os" != "Darwin" ]; then
    echo "build.sh: macOS (Darwin) is currently supported (Phase 1); Linux GTK (Phase 2) and Windows Win32 (Phase 3) are deferred per ADR-0017" >&2
    exit 1
fi

archs=${ARCHS:-$(uname -m)}
build_dir="$root/.build/cmake-cocoa"

if [ ! -f "$src/iup/external/CMakeLists.txt" ]; then
    echo "fetching gen2brain/iup-go@$commit into $src"
    mkdir -p "$src"
    git init -q "$src"
    git -C "$src" remote remove origin 2>/dev/null || true
    git -C "$src" remote add origin https://github.com/gen2brain/iup-go
    git -C "$src" fetch -q --depth 1 origin "$commit"
    git -C "$src" checkout -q FETCH_HEAD
fi

patches_dir="$root/patches"

# Apply the local Cocoa compatibility patches to the pinned upstream sources.
# Each patch is a normal git-style diff; already-applied patches are skipped so
# repeated builds are idempotent.
for patch_file in "$patches_dir"/*.patch; do
    [ -f "$patch_file" ] || continue
    if git -C "$src" apply --check "$patch_file" 2>/dev/null; then
        continue
    fi
    if ! git -C "$src" apply --check --reverse "$patch_file" 2>/dev/null; then
        echo "build.sh: patch does not apply: $patch_file" >&2
        echo "build.sh: remove $src and rebuild to fetch the pinned upstream source." >&2
        exit 1
    fi
done

for patch_file in "$patches_dir"/*.patch; do
    [ -f "$patch_file" ] || continue
    if git -C "$src" apply --check "$patch_file" 2>/dev/null; then
        echo "applying $(basename "$patch_file")"
        git -C "$src" apply "$patch_file"
    fi
done

# Use RelWithDebInfo (-O2 -g -DNDEBUG) with LTO, then strip local symbols from
# the final dylib.
cmake -S "$src/iup/external" -B "$build_dir" \
    -DIUP_BACKEND=cocoa \
    -DBUILD_SHARED_LIBS=OFF \
    -DCMAKE_POSITION_INDEPENDENT_CODE=ON \
    -DCMAKE_BUILD_TYPE=RelWithDebInfo \
    -DCMAKE_INTERPROCEDURAL_OPTIMIZATION_RELWITHDEBINFO=ON \
    -DCMAKE_OSX_ARCHITECTURES="$archs"

cmake --build "$build_dir" -j"$(sysctl -n hw.ncpu)"

libiup=$(find "$build_dir" -maxdepth 3 -name 'libiup*.a' | head -n 1)
if [ -z "$libiup" ] || [ ! -f "$libiup" ]; then
    echo "build.sh: failed to locate static libiup.a in $build_dir" >&2
    exit 1
fi

mkdir -p "$root/lib"
out="$root/lib/libonde_gui.dylib"

arch_flags=""
for a in $(printf '%s' "$archs" | tr ';' ' '); do
    arch_flags="$arch_flags -arch $a"
done

echo "linking combined library $out ($archs)"
# Thin-LTO bitcode must be linked by the compiler toolchain CMake used for IUP.
host_cc=$(sed -n 's/^CMAKE_C_COMPILER:[^=]*=//p' "$build_dir/CMakeCache.txt" | head -n 1)
host_cc=${host_cc:-clang}
# shellcheck disable=SC2086
"$host_cc" -shared -fPIC -O2 -flto=thin $arch_flags \
    -Wall -Wextra -Werror \
    -o "$out" \
    "$root/shim/gui_shim.c" \
    "$root/shim/gui_wait_cocoa.m" \
    -I"$src/iup/external/include" \
    -I"$root/shim" \
    -Wl,-force_load,"$libiup" \
    -Wl,-install_name,@rpath/libonde_gui.dylib \
    -framework Cocoa \
    -framework CoreFoundation \
    -framework QuartzCore \
    -framework ImageIO \
    -framework SystemConfiguration \
    -framework UserNotifications \
    -framework CoreLocation

strip -x "$out"

# Verify both shim and IUP symbols are exported in the single image.
for sym in _gui_open _gui_wait_until _gui_drain _gui_draw_linear_gradient_stops _gui_draw_radial_gradient_stops _gui_draw_rgba _gui_draw_rgba_premultiplied _IupOpen _IupStoreAttribute _IupDialog; do
    if ! nm -gU "$out" | /usr/bin/grep -q " $sym\$"; then
        echo "build.sh: missing expected exported symbol $sym in $out" >&2
        exit 1
    fi
done

size=$(stat -f %z "$out")
echo "built $out ($size bytes, $archs)"
