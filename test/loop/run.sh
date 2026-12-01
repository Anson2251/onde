#!/usr/bin/env bash
# The onde:loop suite (ADR-0014 WP2a): poll sources, validation and unregister.
#
#   ./test/loop/run.sh
#   ONDE=target/release/onde ./test/loop/run.sh
set -uo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
root="$(cd "$here/../.." && pwd)"
onde="${ONDE:-$root/target/debug/onde}"

if [ ! -x "$onde" ]; then
  echo "no onde binary at '$onde'; run 'cargo build' or set ONDE=" >&2
  exit 2
fi

fail=0
note() { printf '%s\n' "$*"; }

for test in "$here"/*.test.js; do
  name="$(basename "$test" .test.js)"
  if "$onde" "$test"; then
    note "ok        $name"
  else
    note "FAIL      $name"
    fail=$((fail + 1))
  fi
done

if [ "$fail" -ne 0 ]; then
  note "$fail loop case(s) failed"
  exit 1
fi
