#!/usr/bin/env bash
# Feature-flag acceptance: `node-net`, `node-tls`, `node-crypto`, `node-sqlite` and `node-zlib`
# are default features; a build can leave any of them out, and requiring a module that was left
# out must name the missing feature. `node-tls` implies `node-net`.
#
#   ./test/features/run.sh
#   ONDE_DEFAULT=... ONDE_MINIMAL=... ONDE_NET=... ONDE_TLS=... ONDE_CRYPTO=... \
#     ONDE_SQLITE=... ONDE_ZLIB=... ./test/features/run.sh
#
# With no variables set the script builds the matrix in the normal target directory and restores
# the default build on exit. With all six paths set it uses those binaries and runs no cargo build,
# which is how CI avoids rebuilding the same variants in the test stage.
#
# `--build <dir>` is the other half of that split: build the variants (release, the profile the
# suite tests in CI) into `<dir>/onde-<variant>` and exit without asserting, so the test stage can
# download them. `--only` narrows the set; CI builds the whole matrix on Linux and just `minimal`
# elsewhere, where `test/features` is skipped.
#
#   ./test/features/run.sh --build dist/variants
#   ./test/features/run.sh --build dist/variants --only net tls
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
root="$(cd "$here/../.." && pwd)"

build_dir=""
only=""
while [ $# -gt 0 ]; do
    case "$1" in
        --build)
            shift
            [ $# -gt 0 ] || { echo "features: --build needs a directory" >&2; exit 2; }
            build_dir="$1"
            shift
            ;;
        --only)
            shift
            [ $# -gt 0 ] || { echo "features: --only needs variant names" >&2; exit 2; }
            only="$1"
            shift
            ;;
        -h | --help)
            sed -n '2,20p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
            exit 0
            ;;
        *)
            echo "features: unknown argument '$1'" >&2
            exit 2
            ;;
    esac
done

# Build mode: one binary per variant, named the way the harnesses read them.
if [ -n "$build_dir" ]; then
    mkdir -p "$build_dir"
    build_dir="$(cd "$build_dir" && pwd)"
    for variant in ${only:-minimal net tls crypto sqlite zlib}; do
        case "$variant" in
            minimal) args="" ;;
            net) args="--features node-net" ;;
            tls) args="--features node-tls" ;;
            crypto) args="--features node-crypto" ;;
            sqlite) args="--features node-sqlite" ;;
            zlib) args="--features node-zlib" ;;
            *)
                echo "features: unknown variant '$variant'" >&2
                exit 2
                ;;
        esac
        echo "== cargo build --release -p ln-cli --no-default-features $args"
        # shellcheck disable=SC2086 # the feature flag is the point of the loop
        cargo build -q --locked --release -p ln-cli --no-default-features $args
        cp target/release/onde "$build_dir/onde-$variant"
    done
    echo "== restoring the default build"
    cargo build -q --locked --release -p ln-cli
    echo "feature variants: $build_dir"
    exit 0
fi
default_bin="${ONDE_DEFAULT:-${ONDE:-$root/target/debug/onde}}"
minimal_bin="${ONDE_MINIMAL:-}"
net_bin="${ONDE_NET:-}"
tls_bin="${ONDE_TLS:-}"
crypto_bin="${ONDE_CRYPTO:-}"
sqlite_bin="${ONDE_SQLITE:-}"
zlib_bin="${ONDE_ZLIB:-}"

prebuilt=0
if [ -n "$minimal_bin$net_bin$tls_bin$crypto_bin$sqlite_bin$zlib_bin" ]; then
  prebuilt=1
  for path in "$default_bin" "$minimal_bin" "$net_bin" "$tls_bin" "$crypto_bin" "$sqlite_bin" "$zlib_bin"; do
    if [ ! -x "$path" ]; then
      echo "feature matrix: not executable: $path" >&2
      exit 2
    fi
  done
fi

onde="$default_bin"

restore() {
  if [ "$prebuilt" -eq 0 ]; then
    cargo build -q -p ln-cli >/dev/null 2>&1 || true
  fi
}
trap restore EXIT

build() {
  echo "== cargo build -p ln-cli $*"
  cargo build -q -p ln-cli "$@"
}

use() { # binary
  onde="$1"
  if [ ! -x "$onde" ]; then
    echo "feature matrix: no onde binary at '$onde'" >&2
    exit 2
  fi
}

use_variant() { # binary, cargo args...
  local binary="$1"
  shift
  if [ "$prebuilt" -eq 1 ]; then
    use "$binary"
  else
    build "$@"
    use "$root/target/debug/onde"
  fi
}

loads() { # specifier, marker property exported by the module
  "$onde" -e "const m = require('$1'); console.log(typeof m.$2)" | grep -qx function
}

fails_with_feature() { # specifier, feature
  local specifier="$1" feature="$2" out
  out="$("$onde" -e "
    try { require('$specifier'); console.log('loaded'); }
    catch (error) { console.log(error.code); console.log(error.message); }
  ")"
  if ! grep -q "ERR_UNKNOWN_BUILTIN_MODULE" <<<"$out"; then
    echo "FAIL: $specifier did not fail with ERR_UNKNOWN_BUILTIN_MODULE" >&2
    printf '%s\n' "$out" >&2
    return 1
  fi
  if ! grep -Fq "node:${specifier#node:} is not available: the \`$feature\` feature is not enabled in this build" <<<"$out"; then
    echo "FAIL: $specifier message does not name $feature" >&2
    printf '%s\n' "$out" >&2
    return 1
  fi
  if ! grep -Fq -- "--features $feature" <<<"$out"; then
    echo "FAIL: $specifier message does not show how to include the feature" >&2
    printf '%s\n' "$out" >&2
    return 1
  fi
}

esm_fails_with_feature() { # specifier, feature
  local specifier="$1" feature="$2" directory file out
  directory="$(mktemp -d)"
  file="$directory/probe.mjs"
  printf 'try { await import("%s"); } catch (error) { console.log(error.code); console.log(error.message); }\n' "$specifier" >"$file"
  out="$("$onde" "$file")"
  rm -rf "$directory"
  grep -q "ERR_UNKNOWN_BUILTIN_MODULE" <<<"$out"
  grep -Fq "\`$feature\` feature is not enabled in this build" <<<"$out"
}

constants_survives() { # the deprecated grab bag must load with the crypto module gone
  "$onde" -e '
    const constants = require("constants");
    console.log(typeof constants, Object.keys(constants).length > 0);
  ' | grep -qx "object true"
}

has_dependency() { # crate-name, cargo tree args...
  local dependency="$1"
  shift
  cargo tree -p ln-runtime --edges normal "$@" 2>/dev/null | grep -q " ${dependency} v"
}

builtin_table() {
  "$onde" -e '
    const module = require("module");
    const names = ["net", "http", "https", "tls", "dns", "crypto", "sqlite", "zlib"];
    console.log(names.map((name) => module.isBuiltin("node:" + name)).join(" "));
  '
}

expect_table() { # expected line, label
  local actual
  actual="$(builtin_table)"
  if [ "$actual" != "$1" ]; then
    echo "FAIL: $2 builtin table is '$actual', expected '$1'" >&2
    exit 1
  fi
}

# The table order: net http https tls dns crypto sqlite zlib.
ALL="true true true true true true true true"
NONE_OF_THEM="false false false false false false false false"
NET_ONLY="true true false false true false false false"
NET_AND_TLS="true true true true true false false false"
CRYPTO_ONLY="false false false false false true false false"

loads_all() {
  loads node:net createServer
  loads node:http createServer
  loads node:https createServer
  loads node:tls connect
  loads node:dns lookup
  loads node:crypto createHash
  loads node:sqlite Database
  loads node:zlib gzipSync
}

fails_net_tls_crypto() {
  fails_with_feature node:net node-net
  fails_with_feature node:http node-net
  fails_with_feature node:dns node-net
  fails_with_feature node:tls node-tls
  fails_with_feature node:https node-tls
  fails_with_feature node:crypto node-crypto
}

# ------------------------------------------------------------------------------------------------
# All features: the normal build.
# ------------------------------------------------------------------------------------------------
if [ "$prebuilt" -eq 1 ]; then
  use "$default_bin"
else
  build
  use "$root/target/debug/onde"
fi
"$onde" -e 'console.log(1 + 1)' | grep -qx 2
loads_all
expect_table "$ALL" "default"
has_dependency ln-zlib
has_dependency libsqlite3-sys
has_dependency ln-http
has_dependency rustls
has_dependency ln-crypto
echo "ok        default build has every module"

# ------------------------------------------------------------------------------------------------
# No features: every module reports the missing feature, CJS and ESM.
# ------------------------------------------------------------------------------------------------
use_variant "$minimal_bin" --no-default-features
"$onde" -e 'console.log(1 + 1)' | grep -qx 2
fails_net_tls_crypto
fails_with_feature node:sqlite node-sqlite
fails_with_feature node:zlib node-zlib
# The bare specifiers resolve to the same builtins (except sqlite, which is node:-only).
fails_with_feature net node-net
fails_with_feature crypto node-crypto
constants_survives
esm_fails_with_feature node:net node-net
esm_fails_with_feature node:crypto node-crypto
esm_fails_with_feature node:sqlite node-sqlite
expect_table "$NONE_OF_THEM" "no-feature"
if has_dependency ln-zlib --no-default-features \
  || has_dependency libsqlite3-sys --no-default-features \
  || has_dependency ln-http --no-default-features \
  || has_dependency rustls --no-default-features \
  || has_dependency ln-crypto --no-default-features; then
  echo "FAIL: a no-feature onde still links an optional module dependency" >&2
  exit 1
fi
echo "ok        no features: readable errors, no optional dependencies linked"

# ------------------------------------------------------------------------------------------------
# Network only: sockets and HTTP/1.1, no rustls, no TLS module.
# ------------------------------------------------------------------------------------------------
use_variant "$net_bin" --no-default-features --features node-net
loads node:net createServer
loads node:http createServer
loads node:dns lookup
fails_with_feature node:tls node-tls
fails_with_feature node:https node-tls
fails_with_feature node:crypto node-crypto
expect_table "$NET_ONLY" "node-net-only"
has_dependency ln-http --no-default-features --features node-net
if has_dependency rustls --no-default-features --features node-net; then
  echo "FAIL: an onde with only node-net still links rustls" >&2
  exit 1
fi
if has_dependency ln-crypto --no-default-features --features node-net; then
  echo "FAIL: an onde with only node-net still links ln-crypto" >&2
  exit 1
fi
echo "ok        node-net only: sockets and http, no tls, no rustls"

# ------------------------------------------------------------------------------------------------
# TLS: implies net, so every socket module plus tls/https is present.
# ------------------------------------------------------------------------------------------------
use_variant "$tls_bin" --no-default-features --features node-tls
loads node:net createServer
loads node:http createServer
loads node:tls connect
loads node:https createServer
loads node:dns lookup
fails_with_feature node:crypto node-crypto
expect_table "$NET_AND_TLS" "node-tls-only"
has_dependency rustls --no-default-features --features node-tls
has_dependency ln-http --no-default-features --features node-tls
if has_dependency ln-crypto --no-default-features --features node-tls; then
  echo "FAIL: an onde with only node-tls still links ln-crypto" >&2
  exit 1
fi
echo "ok        node-tls only: tls implies net, rustls linked"

# ------------------------------------------------------------------------------------------------
# Crypto alone: the module is independent of the network flags.
# ------------------------------------------------------------------------------------------------
use_variant "$crypto_bin" --no-default-features --features node-crypto
loads node:crypto createHash
constants_survives
if has_dependency rustls --no-default-features --features node-crypto \
  || has_dependency ln-http --no-default-features --features node-crypto; then
  echo "FAIL: an onde with only node-crypto still links the network stack" >&2
  exit 1
fi
expect_table "$CRYPTO_ONLY" "node-crypto-only"
echo "ok        node-crypto only: crypto without any socket code"

# ------------------------------------------------------------------------------------------------
# Standalone modules keep their own flags.
# ------------------------------------------------------------------------------------------------
use_variant "$sqlite_bin" --no-default-features --features node-sqlite
loads node:sqlite Database
fails_with_feature node:zlib node-zlib
fails_with_feature node:net node-net
has_dependency libsqlite3-sys --no-default-features --features node-sqlite
if has_dependency ln-zlib --no-default-features --features node-sqlite; then
  echo "FAIL: an onde with only node-sqlite still links zlib" >&2
  exit 1
fi
echo "ok        node-sqlite only"

use_variant "$zlib_bin" --no-default-features --features node-zlib
loads node:zlib gzipSync
fails_with_feature node:sqlite node-sqlite
fails_with_feature node:net node-net
has_dependency ln-zlib --no-default-features --features node-zlib
if has_dependency libsqlite3-sys --no-default-features --features node-zlib; then
  echo "FAIL: an onde with only node-zlib still links SQLite" >&2
  exit 1
fi
echo "ok        node-zlib only"

if [ "$prebuilt" -eq 1 ]; then
  echo "ok        prebuilt matrix from the build stage"
else
  # Restore the default build before the script exits (the trap covers failures too).
  restore
  use "$root/target/debug/onde"
  loads_all
  echo "ok        default build restored"
fi
