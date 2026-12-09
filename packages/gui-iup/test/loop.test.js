"use strict";

const assert = require("assert");
const fs = require("fs");
const path = require("path");
const loop = require("onde:loop");
const gui = require("..");

async function main() {
    // 1. Concurrent onde timers, fs.promises, and loop.wake() wake a blocked gui.run().
    const dlg = gui.dialog({
        title: "Loop Test",
        size: "180x80",
        children: [gui.label("loop")],
    });
    gui.show(dlg);

    gui.diagnostics.resetLatency();
    gui.diagnostics.resetWakes();

    const started = Date.now();
    let timerFiredAt = 0;
    let fsReadOk = false;
    let iupTicks = 0;

    setTimeout(() => {
        timerFiredAt = Date.now() - started;
    }, 60);

    const pkgJsonPromise = fs.promises
        .readFile(path.resolve(__dirname, "..", "package.json"), "utf8")
        .then((raw) => {
            const parsed = JSON.parse(raw);
            assert.strictEqual(parsed.name, "@onde/gui-iup");
            fsReadOk = true;
        });

    setTimeout(() => {
        loop.wake();
    }, 100);

    // Let initial Cocoa window mapping settle before measuring steady-state idle wakes.
    let idleWakes = 0;
    let tickTimer = null;

    setTimeout(() => {
        gui.diagnostics.resetWakes();
    }, 300);

    setTimeout(() => {
        idleWakes = gui.diagnostics.wakes();
        gui.diagnostics.resetLatency();
        // Now run a 20 ms native IUP timer for 5 ticks to check dispatch latency.
        tickTimer = gui.timer(20, () => {
            iupTicks += 1;
            if (iupTicks >= 5) {
                tickTimer.set("RUN", false);
                tickTimer.destroy();
                gui.quit(0);
            }
        });
    }, 750);

    const guard = setTimeout(() => {
        gui.quit(99);
    }, 4000);

    const code = await gui.run({ handleSignals: false });
    clearTimeout(guard);
    await pkgJsonPromise;

    assert.strictEqual(code, 0, `expected exit code 0, got ${code}`);
    assert.ok(fsReadOk, "fs.promises.readFile should complete during gui.run()");
    assert.ok(
        timerFiredAt >= 40 && timerFiredAt < 300,
        `setTimeout(60) fired at ${timerFiredAt}ms`,
    );
    assert.ok(
        idleWakes < 45,
        `expected low steady-state idle wakes (no polling loop), got ${idleWakes}`,
    );
    assert.ok(iupTicks >= 5, `expected >= 5 IUP ticks, got ${iupTicks}`);

    const lat = gui.diagnostics.latency();
    assert.ok(lat.count >= 5, `expected >= 5 latency samples, got ${lat.count}`);
    assert.ok(lat.avg < 15, `expected low average dispatch latency, got ${lat.avg}ms`);

    console.log(
        `loop.test.js: PASS (timer=${timerFiredAt}ms, idleWakes=${idleWakes}, latency avg=${lat.avg}ms max=${lat.max}ms)`,
    );
}

main().catch((err) => {
    console.error(err);
    gui.close();
    process.exit(1);
});
