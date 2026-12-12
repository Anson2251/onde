"use strict";

// Isolated detachBox floating-window test.
//
// Keeping this in the main declarative process makes ITERM/AppKit's event queue carry state from
// the preceding widget matrix and intermittently segfaults inside iupDialogShowXY -> IupFlush
// while the float window is shown. The same sequence is stable in a fresh process.

const assert = require("assert");
const gui = require("..");
const { h } = gui;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function main() {
    const dbRef = { current: null };
    const render = (n) =>
        h.dialog({ title: "Detach Regression" }, [
            h.frame(
                { title: "Holder" },
                h.detachBox(
                    { ref: dbRef, showGrip: true, restoreWhenClosed: true },
                    h.label(`Detached ${n}`),
                ),
            ),
        ]);

    const dm = gui.mount(render(0));
    dm.root.show();
    assert.ok(dbRef.current, "detachBox should be mounted");
    await sleep(80);

    dbRef.current.set("DETACH", null);
    await sleep(120);
    dm.update(render(1));
    await sleep(80);

    dbRef.current.set("RESTORE", null);
    await sleep(120);
    dm.update(render(2));
    await sleep(80);
    dm.destroy();
    gui.close();
    console.log("detach.test.js: PASS");
}

main().catch((error) => {
    console.error(error && error.stack ? error.stack : error);
    try {
        gui.close();
    } catch {
        // Ignore teardown failures.
    }
    process.exit(1);
});
