#!/usr/bin/env bash
# End-to-end M12 plugin suite (ADR-0012):
#   - Compiles C (`cc`) and Rust (`rustc --crate-type cdylib`) fixture plugins plus a `target:"any"`
#     system-FFI plugin
#   - Packs `.tar.zst` archives via `tuckbox plugin pack` running on `onde` (`onde:zstd`)
#   - Installs, verifies, loads (CJS + ESM), checks permissions (`ffi.load`), tests no-upward-walk,
#     tamper detection + `ci` repair, hand-vendored `ls` merge + remove protection, and removal.
#
#   ./test/plugins/run.sh
#   ONDE=target/release/onde ./test/plugins/run.sh
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
root="$(cd "$here/../.." && pwd)"
onde="${ONDE:-$root/target/debug/onde}"
tuckbox="$root/tuckbox/bin/tuckbox.js"

if [ ! -x "$onde" ]; then
  echo "plugins: no onde binary at '$onde'; run 'cargo build -p ln-cli' or set ONDE=" >&2
  exit 2
fi
onde="$(cd "$(dirname "$onde")" && pwd)/$(basename "$onde")"
if [ ! -f "$root/tuckbox/dist/cli.js" ]; then
  echo "plugins: tuckbox/dist/cli.js missing; run 'cd tuckbox && pnpm build'" >&2
  exit 2
fi

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

case "$(uname -s)" in
  Darwin) ext="dylib" ;;
  *) ext="so" ;;
esac

target="$("$onde" -e 'console.log(globalThis.__ln_host.pluginMeta().target); undefined')"
echo "== host target: $target (.$ext)"

# --- 1. Build C and Rust cdylib fixture directories --------------------------------------------

c_dir="$work/src-c-math"
mkdir -p "$c_dir/lib"
cp "$here/fixtures/c-math/index.js" "$here/fixtures/c-math/package.json" "$c_dir/"
cc -shared -fPIC -O2 -o "$c_dir/lib/libc_math.$ext" "$here/fixtures/c-math/src/c_math.c"
cat > "$c_dir/onde.plugin.json" <<EOF
{
  "format": "onde-plugin/1",
  "name": "@test/c-math",
  "version": "1.0.0",
  "target": "$target",
  "engines": { "onde": ">=0.1.0" },
  "artifacts": { "native": { "dylib": "lib/libc_math.$ext" } }
}
EOF

rust_dir="$work/src-rust-hash"
mkdir -p "$rust_dir/lib"
cp "$here/fixtures/rust-hash/index.js" "$here/fixtures/rust-hash/package.json" "$rust_dir/"
rustc --edition 2021 --crate-type cdylib -O -o "$rust_dir/lib/librust_hash.$ext" "$here/fixtures/rust-hash/src/lib.rs"
cat > "$rust_dir/onde.plugin.json" <<EOF
{
  "format": "onde-plugin/1",
  "name": "@test/rust-hash",
  "version": "1.0.0",
  "target": "$target",
  "engines": { "onde": ">=0.1.0" },
  "artifacts": { "native": { "dylib": "lib/librust_hash.$ext" } }
}
EOF

# --- 2. Pack all three plugins as `.tar.zst` using tuckbox on onde -----------------------------

proj="$work/project"
mkdir -p "$proj/dist" "$proj/sub"

(cd "$proj" && "$onde" "$tuckbox" plugin pack "$c_dir" -o "dist/c-math.tar.zst")
(cd "$proj" && "$onde" "$tuckbox" plugin pack "$rust_dir" -o "dist/rust-hash.tar.zst")
(cd "$proj" && "$onde" "$tuckbox" plugin pack "$here/fixtures/sys-strlen" -o "dist/sys-strlen.tar.zst")

# --- 3. Install via `tuckbox plugin add` & verify ----------------------------------------------

(cd "$proj" && "$onde" "$tuckbox" plugin add dist/c-math.tar.zst dist/rust-hash.tar.zst dist/sys-strlen.tar.zst)
(cd "$proj" && "$onde" "$tuckbox" plugin verify)
echo "ok        tuckbox plugin pack + add + verify (C, Rust, target:any)"

# --- 4. Load all three plugins in onde (CJS + ESM) ---------------------------------------------

cat > "$proj/sub/app.mjs" <<'EOF'
import assert from "node:assert";
import { createRequire } from "node:module";
import plugin from "onde:plugin";
import rustHash from "onde:plugin/@test/rust-hash";

const require = createRequire(import.meta.url);
const cMath = require("onde:plugin/@test/c-math");
const sysStrlen = require("onde:plugin/sys-strlen");

assert.strictEqual(cMath.add(20, 22), 42);
assert.strictEqual(cMath.mul(6, 7), 42);

// Reference 64-bit FNV-1a("onde") computed in JS BigInt
function refFnv1a(str) {
  let h = 0xcbf29ce484222325n;
  for (const b of Buffer.from(str, "utf8")) {
    h ^= BigInt(b);
    h = (h * 0x0100000001b3n) & 0xffffffffffffffffn;
  }
  return h;
}
assert.strictEqual(rustHash.fnv1a("onde"), refFnv1a("onde"));
assert.strictEqual(sysStrlen.strlen("onde-plugin"), 11);

const listed = plugin.list();
for (const id of ["@test/c-math", "@test/rust-hash", "sys-strlen"]) {
  const rec = listed.find((r) => r.id === id);
  assert(rec && rec.active && rec.usable && rec.reason === null, `bad record for ${id}`);
}

cMath.close();
rustHash.close();
sysStrlen.close();
console.log("load-all-ok");
EOF

out="$("$onde" "$proj/sub/app.mjs")"
[ "$out" = "load-all-ok" ] || { echo "FAIL load-all: $out" >&2; exit 1; }
echo "ok        CJS + ESM load of C cdylib, Rust cdylib, and target:any plugins"

# --- 4b. Bare & scoped plugin fallback + ambiguity detection -----------------------------------

cat > "$proj/sub/fallback.mjs" <<'EOF'
import assert from "node:assert";
import { createRequire } from "node:module";
import rustHashShort from "rust-hash";
import rustHashScoped from "@test/rust-hash";

const require = createRequire(import.meta.url);
const cMathShort = require("c-math");
const cMathScoped = require("@test/c-math");
const sysStrlen = require("sys-strlen");

assert.strictEqual(cMathShort, cMathScoped);
assert.strictEqual(rustHashShort, rustHashScoped);
assert.strictEqual(cMathShort.add(10, 32), 42);
assert.strictEqual(sysStrlen.strlen("short"), 5);

cMathShort.close();
rustHashShort.close();
sysStrlen.close();
console.log("fallback-ok");
EOF

out="$("$onde" "$proj/sub/fallback.mjs")"
[ "$out" = "fallback-ok" ] || { echo "FAIL fallback: $out" >&2; exit 1; }

mkdir -p "$proj/alt-plugins/@other/c-math"
printf 'module.exports = { vendor: "other" };\n' > "$proj/alt-plugins/@other/c-math/index.js"
cat > "$proj/sub/ambiguous.js" <<'EOF'
const assert = require("node:assert");
let caught = null;
try {
  require("c-math");
} catch (err) {
  caught = err;
}
assert(caught && caught.code === "ERR_AMBIGUOUS_PLUGIN", `expected ERR_AMBIGUOUS_PLUGIN, got ${caught && caught.code}`);
assert(caught.message.includes("@other/c-math") && caught.message.includes("@test/c-math"), caught.message);
assert.strictEqual(require("@other/c-math").vendor, "other");
const m = require("@test/c-math");
assert.strictEqual(m.add(1, 2), 3);
m.close();
console.log("ambiguous-ok");
EOF

out="$(ONDE_PLUGIN_PATH="$proj/alt-plugins" "$onde" "$proj/sub/ambiguous.js")"
[ "$out" = "ambiguous-ok" ] || { echo "FAIL ambiguous: $out" >&2; exit 1; }
rm -rf "$proj/alt-plugins"
echo "ok        bare & scoped plugin fallback + ERR_AMBIGUOUS_PLUGIN disambiguation"

# --- 5. No upward walk across project boundaries -----------------------------------------------

mkdir -p "$proj/child"
echo '{"name":"child"}' > "$proj/child/package.json"
cat > "$proj/child/app.js" <<'EOF'
try {
  require("onde:plugin/@test/c-math");
  process.exit(1);
} catch (err) {
  if (err.code !== "ERR_MODULE_NOT_FOUND") {
    console.error("wrong error:", err.code, err.message);
    process.exit(1);
  }
  console.log("no-upward-walk-ok");
}
EOF
out="$("$onde" "$proj/child/app.js")"
[ "$out" = "no-upward-walk-ok" ] || { echo "FAIL no-upward-walk: $out" >&2; exit 1; }
echo "ok        no upward walk to parent project plugins/"

# --- 6. Permission gate (`ffi.load`) -----------------------------------------------------------

cat > "$proj/sub/perm.js" <<'EOF'
try {
  require("onde:plugin/@test/c-math");
  console.log("loaded");
} catch (err) {
  console.log(`${err.code}:${err.capability || ""}`);
}
EOF

denied="$("$onde" --permission "--allow-fs-read=$proj" "$proj/sub/perm.js")"
[ "$denied" = "ERR_ACCESS_DENIED:ffi.load" ] || { echo "FAIL perm deny: $denied" >&2; exit 1; }
allowed="$("$onde" --permission "--allow-fs-read=$proj" --allow-ffi "$proj/sub/perm.js")"
[ "$allowed" = "loaded" ] || { echo "FAIL perm allow: $allowed" >&2; exit 1; }
echo "ok        --permission blocks native plugin load without --allow-ffi and allows with it"

# --- 7. Tamper detection, `ci` repair, hand-vendored merge, and remove -------------------------

printf '\n// tampered\n' >> "$proj/plugins/@test/c-math/index.js"
if (cd "$proj" && "$onde" "$tuckbox" plugin verify >/dev/null 2>&1); then
  echo "FAIL verify should have failed after tamper" >&2
  exit 1
fi
(cd "$proj" && "$onde" "$tuckbox" plugin ci)
(cd "$proj" && "$onde" "$tuckbox" plugin verify)
echo "ok        tamper detected by verify and repaired by ci"

# Hand-vendored manifest-less plugin appears in `tuckbox plugin ls` as [vendored] and resists remove.
mkdir -p "$proj/plugins/hand-made"
echo 'module.exports = { hand: true };' > "$proj/plugins/hand-made/index.js"
ls_out="$(cd "$proj" && "$onde" "$tuckbox" plugin ls)"
echo "$ls_out" | grep -q 'hand-made@unversioned (unknown) \[vendored\]' || {
  echo "FAIL ls missing vendored plugin: $ls_out" >&2
  exit 1
}
if (cd "$proj" && "$onde" "$tuckbox" plugin remove hand-made >/dev/null 2>&1); then
  echo "FAIL remove must refuse hand-vendored plugin" >&2
  exit 1
fi
test -f "$proj/plugins/hand-made/index.js"

# Managed plugin removal works cleanly.
(cd "$proj" && "$onde" "$tuckbox" plugin remove @test/c-math)
test ! -d "$proj/plugins/@test/c-math"
echo "ok        tuckbox plugin ls live merge, vendored protection, and managed remove"

# --- 8. Symlinked plugin dirs, broken symlinks, numeric prerelease semver, ONDE_PLUGIN_PATH shadow ---

mkdir -p "$work/symlink-target/linked-plugin" "$work/symlink-target/scoped-target" "$proj/plugins/@linked"
cat > "$work/symlink-target/linked-plugin/onde.plugin.json" <<'EOF'
{
  "format": "onde-plugin/1",
  "name": "linked-plugin",
  "version": "1.0.0",
  "target": "any",
  "engines": { "onde": "<1.0.0-alpha.10 || >=0.1.0" }
}
EOF
printf 'module.exports = { linked: true };\n' > "$work/symlink-target/linked-plugin/index.js"
printf 'module.exports = { scoped: true };\n' > "$work/symlink-target/scoped-target/index.js"
ln -s "$work/symlink-target/linked-plugin" "$proj/plugins/linked-plugin"
ln -s "$work/symlink-target/scoped-target" "$proj/plugins/@linked/sub"
ln -s "$work/does-not-exist" "$proj/plugins/broken-link"
ln -s "$work/does-not-exist" "$proj/plugins/@linked/broken-child"

cat > "$proj/sub/symlink-check.js" <<'EOF'
const assert = require("node:assert");
const plugin = require("onde:plugin");

const linked = require("onde:plugin/linked-plugin");
assert.strictEqual(linked.linked, true);
const scoped = require("onde:plugin/@linked/sub");
assert.strictEqual(scoped.scoped, true);

const records = plugin.list();
const linkedRec = records.find((r) => r.id === "linked-plugin");
assert(linkedRec && linkedRec.active && linkedRec.usable, `expected usable linked-plugin: ${JSON.stringify(linkedRec)}`);
const scopedRec = records.find((r) => r.id === "@linked/sub");
assert(scopedRec && scopedRec.active && scopedRec.usable, `expected usable @linked/sub: ${JSON.stringify(scopedRec)}`);
assert(!records.some((r) => r.id === "broken-link" || r.id === "@linked/broken-child"), "broken symlinks must be skipped");
console.log("symlink-ok");
EOF

out="$("$onde" "$proj/sub/symlink-check.js")"
[ "$out" = "symlink-ok" ] || { echo "FAIL symlink-check: $out" >&2; exit 1; }

# Verify `tuckbox plugin ls` reports [shadowed] when shadowed by ONDE_PLUGIN_PATH.
mkdir -p "$work/env-shadow/sys-strlen"
ls_shadow="$(cd "$proj" && ONDE_PLUGIN_PATH="$work/env-shadow" "$onde" "$tuckbox" plugin ls)"
echo "$ls_shadow" | grep -q 'sys-strlen@.*\[ok\] \[shadowed\]' || {
  echo "FAIL ls missing ONDE_PLUGIN_PATH [shadowed]: $ls_shadow" >&2
  exit 1
}
echo "ok        symlinked plugins, broken symlinks, and ONDE_PLUGIN_PATH [shadowed] in tuckbox plugin ls"

echo "plugins suite passed"
