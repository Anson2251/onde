#!/bin/sh
# Build @onde/litehtml: pinned LiteHTML static library + C++ bridge + Rust renderer.
set -eu

root=$(cd "$(dirname "$0")/.." && pwd)
commit=${LITEHTML_COMMIT:-48b1d377e66a404323e6ebc258e40473c444c33d}
build_root="$root/.build"
src="$build_root/litehtml"
litehtml_build="$build_root/litehtml-build"

host_os=$(uname -s)
case "$host_os" in
    Darwin) dylib="libonde_litehtml.dylib" ;;
    Linux) dylib="libonde_litehtml.so" ;;
    *)
        echo "build.sh: unsupported host $host_os (macOS/Linux only for now)" >&2
        exit 1
        ;;
esac

if [ ! -f "$src/include/litehtml.h" ]; then
    echo "fetching litehtml/litehtml@$commit into $src"
    mkdir -p "$src"
    git init -q "$src"
    git -C "$src" remote remove origin 2>/dev/null || true
    git -C "$src" remote add origin https://github.com/litehtml/litehtml.git
    git -C "$src" fetch -q --depth 1 origin "$commit"
    git -C "$src" checkout -q FETCH_HEAD
fi

cmake -S "$src" -B "$litehtml_build" \
    -DCMAKE_BUILD_TYPE=Release \
    -DCMAKE_POSITION_INDEPENDENT_CODE=ON \
    -DLITEHTML_ENABLE_LINT=OFF \
    -DLITEHTML_BUILD_TESTING=OFF

jobs=$( (sysctl -n hw.ncpu 2>/dev/null || nproc 2>/dev/null || echo 4) )
cmake --build "$litehtml_build" --target litehtml -j"$jobs"

if [ ! -f "$litehtml_build/liblitehtml.a" ] || [ ! -f "$litehtml_build/src/gumbo/libgumbo.a" ]; then
    echo "build.sh: litehtml static libraries were not produced" >&2
    exit 1
fi

echo "building Rust renderer and C++ bridge"
(cd "$root/native" && cargo build --release)

mkdir -p "$root/lib"
cp "$root/native/target/release/$dylib" "$root/lib/$dylib"
echo "built $root/lib/$dylib"
