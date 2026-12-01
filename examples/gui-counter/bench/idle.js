"use strict";

// One idle/benchmark arm for the GUI plugin. `bench/run.sh` drives the matrix; every knob is an
// environment variable so a single file covers the floor, the pump and the loop source.
//
//   BENCH_MS=3000 TICK_MS=20 ./target/debug/onde examples/gui-counter/bench/idle.js
//   GUI_FORCE_PUMP=1 GUI_PUMP_MS=8 TICK_MS=20 ...
//   NO_LOOP=1 ...                         # window only: the startup floor

const gui = require("../plugin/iup.js");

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
gui.resetLatency();
gui.resetWakes();

const finish = () => {
    const gaps = ticks.slice(1).map((t, i) => t - ticks[i]).sort((a, b) => a - b);
    // Lateness against the timer's ideal schedule, anchored at the first tick so startup is not
    // counted as lateness: what a native event pays before its handler.
    const baseline = ticks.length ? ticks[0] : 0;
    const lateness = ticks.map((t, i) => t - baseline - i * tickMs).sort((a, b) => a - b);
    console.log(JSON.stringify({
        arm: noLoop ? "floor" : (process.env.GUI_FORCE_PUMP === "1" ? `pump-${process.env.GUI_PUMP_MS || 8}` : "source"),
        tickMs,
        ticks: ticks.length,
        tickMedian: gaps.length ? gaps[Math.floor(gaps.length / 2)] : null,
        tickMax: gaps.length ? gaps[gaps.length - 1] : null,
        tickLateMedian: lateness.length ? lateness[Math.floor(lateness.length / 2)] : null,
        latency: gui.latency(),
        wakes: gui.wakes(),
    }));
};

setTimeout(() => {
    finish();
    if (noLoop) {
        gui.close();
        process.exit(0);
    }
    gui.quit(0);
}, duration);

if (!noLoop) gui.run().then((code) => process.exit(code));
