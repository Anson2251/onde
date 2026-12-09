"use strict";

// A native macOS counter driven by @onde/gui-iup via `onde:plugin/@onde/gui-iup`.
//
// Setup (from repo root):
//   ./packages/gui-iup/scripts/pack.sh --build
//   (cd examples/gui-counter && ../../target/release/onde ../../tuckbox/bin/tuckbox.js plugin add ../../dist/plugins/onde-gui-iup-*.tar.zst)
//   ./target/release/onde examples/gui-counter/app.js
//
// Handlers are messages, not closures: the C shim tags each widget with an integer id, and the
// single dispatcher maps ids back to the variants the view named.

const gui = require("onde:plugin/@onde/gui-iup");

const Msg = gui.enum("Msg", { Inc: 1, Dec: 2, Reset: 3, Close: 4 });

let count = 0;

const value = gui.label("0", { font: "Helvetica, 32", align: "center", expand: "horizontal" });
const decrement = gui.button("−", { size: "x36", expand: "horizontal", onClick: Msg.Dec });
const increment = gui.button("+", { size: "x36", expand: "horizontal", onClick: Msg.Inc });
const reset = gui.button("Reset", {
    size: "x36",
    expand: "horizontal",
    onClick: Msg.Reset,
});

const buttons = gui.hbox([decrement, increment], {
    gap: 8,
    margin: "0x0",
    expand: "horizontal",
});
const body = gui.vbox([value, buttons, reset], { gap: 8 });

const window = gui.dialog({
    title: "Counter",
    size: "280x200",
    margin: "12x12",
    resizable: false,
    topmost: true,
    children: [body],
    onClose: Msg.Close,
});

gui.dispatch((msg) => {
    switch (msg) {
        case Msg.Inc:
            count += 1;
            break;
        case Msg.Dec:
            count -= 1;
            break;
        case Msg.Reset:
            count = 0;
            break;
        case Msg.Close:
            console.log("[counter] window closed");
            gui.quit(0);
            return;
        default:
            console.log("[counter] unknown message", msg);
            return;
    }
    value.title = String(count);
    console.log(`[counter] ${msg.name} -> ${count}`);
});

gui.show(window);
console.log(`[counter] IUP ${gui.version()} — window up; close it or Ctrl-C to quit`);

if (process.env.COUNTER_PROBE) {
    setTimeout(() => {
        for (const [name, el] of [
            ["decrement", decrement],
            ["increment", increment],
            ["reset", reset],
        ]) {
            console.log(`[probe] ${name} ${el.get("SCREENPOSITION")} ${el.get("RASTERSIZE")}`);
        }
        console.log(`[probe] window ${window.get("SCREENPOSITION")} ${window.get("RASTERSIZE")}`);
        for (const [name, el] of [
            ["buttons", buttons],
            ["reset", reset],
            ["body", body],
        ]) {
            console.log(
                `[probe] ${name} size=${el.get("SIZE")} raster=${el.get("RASTERSIZE")} expand=${el.get("EXPAND")} client=${el.get("CLIENTSIZE")}`,
            );
        }
    }, 300);
}

gui.run().then((code) => process.exit(code));
