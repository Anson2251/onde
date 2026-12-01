#!/usr/bin/env bash
# Benchmark the GUI plugin's loop architectures with one methodology.
#
#   ./bench/run.sh              # 3 reps, 3 s each
#   REPS=5 BENCH_MS=5000 ./bench/run.sh
#
# Arms:
#   floor      a window with no loop at all (startup floor)
#   pump-N     a JavaScript interval calling IupLoopStep, every N ms (the L1 pump)
#   source     the onde:loop blocking source: CFRunLoopRunInMode with the waker
#
# Each arm runs idle (TICK_MS=0) and with a 20 ms native IUP timer, which is what makes timer
# accuracy and dispatch latency visible. CPU comes from /usr/bin/time; timer and latency numbers
# come from the run itself (the shim timestamps every queued message).
set -uo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
root="$(cd "$here/../../.." && pwd)"
onde="${ONDE:-$root/target/debug/onde}"
reps="${REPS:-3}"
bench_ms="${BENCH_MS:-3000}"

if [ ! -x "$onde" ]; then
    echo "no onde binary at '$onde'; run 'cargo build' or set ONDE=" >&2
    exit 2
fi

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
rows="$work/rows.csv"
: > "$rows"

arm() {
    local name="$1" tick="$2" envs="$3"
    local rep
    for rep in $(seq 1 "$reps"); do
        local timefile="$work/time.txt" outfile="$work/out.json"
        env $envs BENCH_MS="$bench_ms" TICK_MS="$tick" \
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
arm "pump-8" 0 "GUI_FORCE_PUMP=1 GUI_PUMP_MS=8"
arm "pump-8" 20 "GUI_FORCE_PUMP=1 GUI_PUMP_MS=8"
arm "pump-16" 0 "GUI_FORCE_PUMP=1 GUI_PUMP_MS=16"
arm "pump-16" 20 "GUI_FORCE_PUMP=1 GUI_PUMP_MS=16"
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
print("| arm | tick | user | sys | wakes | ticks | tick median | tick max | late median | dispatch avg | dispatch max |")
print("|---|---|---|---|---|---|---|---|---|---|---|")
for key in sorted(cpu):
    name, tick = key
    samples = cpu[key]
    runs_key = f"{name}/{tick}"
    data = runs.get(runs_key, [])
    latencies = [r["latency"] for r in data if r.get("latency", {}).get("count")]
    ticks = [r["ticks"] for r in data if r.get("ticks") is not None]
    wakes = [r["wakes"] for r in data if r.get("wakes") is not None]
    medians = [r["tickMedian"] for r in data if r.get("tickMedian") is not None]
    lates = [r["tickLateMedian"] for r in data if r.get("tickLateMedian") is not None]
    maxima = [r["tickMax"] for r in data if r.get("tickMax") is not None]
    avg_latency = median([l["avg"] for l in latencies]) if latencies else None
    max_latency = max((l["max"] for l in latencies), default=None)
    print(
        "| {} | {} | {:.2f} | {:.2f} | {} | {} | {} | {} | {} | {} | {} |".format(
            name,
            tick or "-",
            median([s[0] for s in samples]),
            median([s[1] for s in samples]),
            int(median(wakes)) if wakes else "-",
            int(median(ticks)) if ticks else "-",
            int(median(medians)) if medians else "-",
            int(max(maxima)) if maxima else "-",
            int(median(lates)) if lates else "-",
            "{:.2f}".format(avg_latency) if avg_latency is not None else "-",
            "{:.2f}".format(max_latency) if max_latency is not None else "-",
        )
    )
PY
