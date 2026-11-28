#!/usr/bin/env bash
# Standalone builds: a released SDK bundle plus the build tool that consumes it, end to end.
#
# The acceptance criterion is the feature's whole promise: `ondec build` produces an executable that
# runs after the project directory *and* the SDK it was built against are deleted. CI hands this
# script the bundle it just fetched (`ONDEC` + `ONDE_SDK`), so the test stage never rebuilds the
# tool or the archive; a developer run stages both from `target/release` instead.
#
# The two fixtures are the ones `crates/ondec/tests/e2e.rs` asserts. That test drives the library
# from inside a cargo run; this script drives the shipped binaries, which is the path a user takes.
set -uo pipefail
cd "$(dirname "$0")/../.."

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

pass=0
fail=0
note() { printf '%s\n' "$*"; }

if [ -n "${ONDEC:-}" ] && [ -n "${ONDE_SDK:-}" ]; then
    ondec="$ONDEC"
    sdk_source="$ONDE_SDK"
    note "== using the released bundle: $ONDEC (SDK $ONDE_SDK)"
else
    note "== building the archive and the tool (release, the profile the bundle ships)"
    if ! cargo build --release -p ln-embed -p ondec; then
        note "standalone: cargo build --release failed"
        exit 2
    fi
    ondec="target/release/ondec"
    tuple=$(target/release/ondec sdk path | xargs basename)
    sdk_source="$work/sdk"
    mkdir -p "$sdk_source"
    cp crates/ln-embed/include/onde.h "$sdk_source/onde.h"
    cp target/release/libonde.a "$sdk_source/libonde-$tuple.a"
fi

# A copy per case: the SDK is deleted before the app runs, so a shared copy would be a stale read.
stage_sdk() {
    local dest="$1"
    cp -R "$sdk_source" "$dest"
}

run_case() {
    local name="$1" entry="$2" args="$3" want_status="$4" want_stdout="$5"
    local project="$work/$name" sdk="$work/$name-sdk" app="$work/$name-app"
    mkdir -p "$project"
    want_stdout="${want_stdout//%APP%/$app}"

    stage_sdk "$sdk"
    if ! "$ondec" build "$project/$entry" --sdk "$sdk" -o "$app" -v > "$work/$name.build.log" 2>&1; then
        note "FAIL      $name: ondec build"
        sed 's/^/          /' "$work/$name.build.log"
        fail=$((fail + 1))
        return
    fi

    # The promise: neither the sources nor the SDK are needed at run time.
    rm -rf "$project" "$sdk"

    local stdout status
    stdout="$("$app" $args 2> "$work/$name.run.log")"
    status=$?
    if [ "$status" != "$want_status" ]; then
        note "FAIL      $name: exit $status, wanted $want_status"
        sed 's/^/          /' "$work/$name.run.log"
        fail=$((fail + 1))
        return
    fi
    if [ "$stdout" != "$want_stdout" ]; then
        note "FAIL      $name: stdout differs"
        diff <(printf '%s\n' "$want_stdout") <(printf '%s\n' "$stdout") | sed 's/^/          /'
        fail=$((fail + 1))
        return
    fi
    note "ok        $name"
    pass=$((pass + 1))
}

# --- ESM: relative imports, a builtin, process.argv and the exit code --------------------------

mkdir -p "$work/esm/src/lib"
cat > "$work/esm/package.json" <<'JSON'
{"name":"app","type":"module"}
JSON
cat > "$work/esm/src/main.js" <<'JS'
import { greet } from './lib/greet.js';
import { join } from 'node:path';
console.log(greet(join('payload', 'standalone')));
console.log(JSON.stringify(process.argv));
process.exitCode = process.argv.length - 2;
JS
cat > "$work/esm/src/lib/greet.js" <<'JS'
export const greet = (where) => `hello from ${where}`;
JS

# The argv shape is Node's single-executable one: exec, exec, then the user's arguments.
run_case esm src/main.js "one two" 2 'hello from payload/standalone
["%APP%","%APP%","one","two"]'

# --- CommonJS: ambient paths come from the payload keys --------------------------------------

mkdir -p "$work/cjs"
cat > "$work/cjs/package.json" <<'JSON'
{"name":"app","type":"commonjs"}
JSON
cat > "$work/cjs/main.cjs" <<'JS'
const { greet } = require('./greet.cjs');
function main() {
    console.log(greet(__dirname));
    console.log(greet(__filename));
}
if (require.main === module) main();
JS
cat > "$work/cjs/greet.cjs" <<'JS'
exports.greet = (where) => 'cjs sees ' + where;
JS

run_case cjs main.cjs "" 0 "$(printf 'cjs sees .\ncjs sees main.js')"

note "standalone: $pass passed, $fail failed"
[ "$fail" -eq 0 ]
