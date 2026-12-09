"use strict";

// One idle/benchmark arm for @onde/gui-iup. `bench/run.sh` drives the matrix; every knob is an
// environment variable so a single file covers the floor and the onde:loop blocking source.
//
//   BENCH_MS=3000 TICK_MS=20 ./target/release/onde examples/gui-counter/bench/idle.js
//   NO_LOOP=1 ...                         # window only: the startup floor

const gui = require("onde:plugin/@onde/gui-iup");

const Msg = gui.enum("Msg", { Tick: 1 });
const duration = Number(process.env.BENCH_MS || 5000);
const tickMs = Number(process.env.TICK_MS || 0);
const noLoop = process.env.NO_LOOP === "1";

const window = gui.dialog({ title: "bench", size: "320x100", children: [gui.label("bench")] });

const started = Date.now();
const ticks = [];
gui.dispatch((msg) => {
    if (msg === Msg.Tick) ticks.push(Date.now() - started);
});

if (tickMs > 0) gui.timer(tickMs, Msg.Tick);
gui.show(window);
// Discard the first half second: first draw and mapping would otherwise dominate the latency tail.
setTimeout(() => {
    gui.diagnostics.resetLatency();
    gui.diagnostics.resetWakes();
}, 500);

const finish = () => {
    const gaps = ticks
        .slice(1)
        .map((t, i) => t - ticks[i])
        .sort((a, b) => a - b);
    console.log(
        JSON.stringify({
            arm: noLoop ? "floor" : "source",
            tickMs,
            ticks: ticks.length,
            tickMedian: gaps.length ? gaps[Math.floor(gaps.length / 2)] : null,
            tickMax: gaps.length ? gaps[gaps.length - 1] : null,
            latency: gui.diagnostics.latency(),
            wakes: gui.diagnostics.wakes(),
        }),
    );
};

setTimeout(() => {
    finish();
    if (noLoop) {
        gui.close();
        process.exit(0);
    }
    gui.quit(0);
}, duration);

if (!noLoop) gui.run({ handleSignals: false }).then((code) => process.exit(code));
