#!/usr/bin/env bash
# Benchmark @onde/gui-iup's loop architecture with one methodology.
#
#   ./bench/run.sh              # 3 reps, 3 s each
#   REPS=5 BENCH_MS=5000 ./bench/run.sh
#
# Automatically packs & installs @onde/gui-iup into a temporary ONDE_PLUGIN_PATH if not
# already installed under examples/gui-counter/plugins/.
set -uo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
example_dir="$(cd "$here/.." && pwd)"
root="$(cd "$here/../../.." && pwd)"
onde="${ONDE:-$root/target/release/onde}"
reps="${REPS:-3}"
bench_ms="${BENCH_MS:-3000}"

if [ ! -x "$onde" ]; then
    echo "no onde binary at '$onde'; run 'cargo build --release -p ln-cli' or set ONDE=" >&2
    exit 2
fi

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

plugin_env=""
if [ ! -d "$example_dir/plugins/@onde/gui-iup" ]; then
    archive="$work/gui-iup.tar.zst"
    ONDE="$onde" "$root/packages/gui-iup/scripts/pack.sh" --out "$archive" >/dev/null
    mkdir -p "$work/proj"
    printf '{"name":"bench","version":"1.0.0"}\n' > "$work/proj/package.json"
    (cd "$work/proj" && "$onde" "$root/tuckbox/bin/tuckbox.js" plugin add "$archive" >/dev/null)
    plugin_env="ONDE_PLUGIN_PATH=$work/proj/plugins"
fi

rows="$work/rows.csv"
: > "$rows"

arm() {
    local name="$1" tick="$2" envs="$3"
    local rep
    for rep in $(seq 1 "$reps"); do
        local timefile="$work/time.txt" outfile="$work/out.json"
        env $plugin_env $envs BENCH_MS="$bench_ms" TICK_MS="$tick" \
            /usr/bin/time -p "$onde" "$here/idle.js" >"$outfile" 2>"$timefile"
        local user sys json
        user=$(awk '/^user/ {print $2}' "$timefile")
        sys=$(awk '/^sys/ {print $2}' "$timefile")
        json=$(tail -n 1 "$outfile")
        printf '%s,%s,%s,%s\n' "$name" "$tick" "$user" "$sys" >> "$work/cpu.csv"
        printf '%s\t%s\n' "$name/$tick" "$json" >> "$rows"
    done
}

: > "$work/cpu.csv"
arm "floor" 0 "NO_LOOP=1"
arm "source" 0 ""
arm "source" 20 ""

python3 - "$work/cpu.csv" "$rows" "$bench_ms" <<'PY'
import json
import sys

cpu_path, rows_path, bench_ms = sys.argv[1], sys.argv[2], int(sys.argv[3])

cpu = {}
for line in open(cpu_path):
    name, tick, user, sys_time = line.strip().split(",")
    cpu.setdefault((name, int(tick)), []).append((float(user), float(sys_time)))

runs = {}
for line in open(rows_path):
    key, payload = line.rstrip("\n").split("\t", 1)
    try:
        runs.setdefault(key, []).append(json.loads(payload))
    except json.JSONDecodeError:
        pass

def median(values):
    values = sorted(values)
    if not values:
        return 0.0
    middle = len(values) // 2
    return values[middle] if len(values) % 2 else (values[middle - 1] + values[middle]) / 2

print(f"# {bench_ms} ms per run; CPU in seconds; latency in ms (queue entry -> handler)\n")
print("| arm | tick | user | sys | wakes | ticks | tick median | tick max | dispatch avg | dispatch max |")
print("|---|---|---|---|---|---|---|---|---|---|")
for key in sorted(cpu):
    name, tick = key
    samples = cpu[key]
    runs_key = f"{name}/{tick}"
    data = runs.get(runs_key, [])
    latencies = [r["latency"] for r in data if r.get("latency", {}).get("count")]
    ticks = [r["ticks"] for r in data if r.get("ticks") is not None]
    wakes = [r["wakes"] for r in data if r.get("wakes") is not None]
    medians = [r["tickMedian"] for r in data if r.get("tickMedian") is not None]
    maxima = [r["tickMax"] for r in data if r.get("tickMax") is not None]
    avg_latency = median([l["avg"] for l in latencies]) if latencies else None
    max_latency = median([l["max"] for l in latencies]) if latencies else None
    print(
        "| {} | {} | {:.2f} | {:.2f} | {} | {} | {} | {} | {} | {} |".format(
            name,
            tick or "-",
            median([s[0] for s in samples]),
            median([s[1] for s in samples]),
            int(median(wakes)) if wakes else "-",
            int(median(ticks)) if ticks else "-",
            int(median(medians)) if medians else "-",
            int(max(maxima)) if maxima else "-",
            "{:.2f}".format(avg_latency) if avg_latency is not None else "-",
            "{:.2f}".format(max_latency) if max_latency is not None else "-",
        )
    )
PY
