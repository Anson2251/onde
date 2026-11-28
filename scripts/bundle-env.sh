#!/usr/bin/env bash
# Emit the environment a downloaded SDK bundle provides.
#
# CI downloads the `onde-bundle-<tuple>` artifact into `dist/bundle/` (it unpacks to a single
# `onde-bundle-<version>-<tuple>/` directory) and the `onde-variants-<tuple>` artifact into
# `dist/variants/`. This script turns that tree into the variables the harnesses read, and restores
# the executable bits a zip drops:
#
#   ./scripts/bundle-env.sh >> "$GITHUB_ENV"                        # CI
#   set -a; eval "$(./scripts/bundle-env.sh dist/bundle)"; set +a   # local (the values are
#                                                                 # assignments, not exported)
#
# The argument is either the bundle directory itself or a directory that contains one; it defaults
# to `dist/bundle`.
set -euo pipefail
cd "$(dirname "$0")/.."

arg="${1:-dist/bundle}"
bundle=""
if [ -f "$arg/onde.h" ] && [ -f "$arg/ondec" ]; then
    bundle="$arg"
else
    bundle=$(find "$arg" -mindepth 1 -maxdepth 1 -type d -name 'onde-bundle-*' 2>/dev/null | sort | head -1)
fi
[ -n "$bundle" ] || {
    echo "bundle-env: no SDK bundle in '$arg' (expected onde-bundle-<version>-<tuple>/)" >&2
    exit 2
}
bundle="$(cd "$bundle" && pwd)"

for tool in onde ondec; do
    [ -f "$bundle/$tool" ] || {
        echo "bundle-env: $bundle has no $tool" >&2
        exit 2
    }
    chmod +x "$bundle/$tool"
    # A zip from a CI artifact drops the mode; chmod fixes it, but say so clearly if the file is
    # not a runnable binary at all (wrong architecture, truncated download) rather than letting the
    # first suite fail with "Permission denied" or "Exec format error".
    "$bundle/$tool" --version >/dev/null 2>&1 || {
        echo "bundle-env: $bundle/$tool does not run" >&2
        exit 2
    }
done

echo "ONDE=$bundle/onde"
echo "ONDE_DEFAULT=$bundle/onde"
echo "ONDE_RELEASE=$bundle/onde"
echo "ONDE_SDK=$bundle"
echo "ONDEC=$bundle/ondec"
echo "RUN=$bundle/onde"
echo "PERF_LITE=$bundle/onde"

# The feature matrix is a separate artifact: it is a test input, not part of a release. It is
# downloaded next to the bundle (`<root>/variants`), so look there first and then beside `$arg`.
variants=""
for candidate in "$(dirname "$bundle")/variants" "$arg/variants"; do
    if [ -d "$candidate" ]; then
        variants="$(cd "$candidate" && pwd)"
        break
    fi
done
if [ -n "$variants" ]; then
    if [ -f "$variants/onde-minimal" ]; then
        chmod +x "$variants/onde-minimal"
        echo "ONDE_MINIMAL=$variants/onde-minimal"
        echo "ONDE_FEATURE_OFF=$variants/onde-minimal"
    fi
    for feature in net tls crypto sqlite zlib; do
        if [ -f "$variants/onde-$feature" ]; then
            chmod +x "$variants/onde-$feature"
            upper=$(printf '%s' "$feature" | tr '[:lower:]' '[:upper:]')
            echo "ONDE_$upper=$variants/onde-$feature"
        fi
    done
fi
