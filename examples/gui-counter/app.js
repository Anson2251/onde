"use strict";

// A counter, on onde, through the IUP plugin in ./plugin.
//
//   ./target/debug/onde examples/gui-counter/app.js
//
// Handlers are messages, not closures: the shim tags each widget with an id, and the single
// dispatcher maps ids back to the variants the view named.

const gui = require("./plugin/iup.js");

const Msg = gui.enum("Msg", { Inc: 1, Dec: 2, Reset: 3, Close: 4 });

let count = 0;

const value = gui.label("0", { font: "Helvetica, 32", align: gui.Align.Center });
// Each button opts into horizontal expansion, so the hbox divides its width between −/+ and Reset
// fills the row below.
const decrement = gui.button("−", { size: "x36", expand: gui.Expand.Horizontal, onClick: Msg.Dec });
const increment = gui.button("+", { size: "x36", expand: gui.Expand.Horizontal, onClick: Msg.Inc });
const reset = gui.button("Reset", { size: "x36", expand: gui.Expand.Horizontal, onClick: Msg.Reset });

// −/+ share the first row; Reset takes the second row on its own, both expanding to the width.
const buttons = gui.hbox([decrement, increment], {
    gap: 8,
    margin: "0x0",
    expand: gui.Expand.Horizontal,
});
const body = gui.vbox([value, buttons, reset], { gap: 8 });

const window = gui.dialog({
    title: "Counter",
    size: "240x150",
    margin: "12x12",
    resizable: false,
    topmost: true,
    children: [body],
    onClose: Msg.Close,
});

// The label keeps its natural height (it draws top-aligned when stretched); the rows below take the
// width, so the window is sized to content rather than to slack.
value.set("EXPAND", gui.Expand.Horizontal);
buttons.set("EXPAND", gui.Expand.Horizontal);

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
            return gui.constants.IUP_CLOSE;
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
    // Report screen positions so a driver script can click a control by point.
    setTimeout(() => {
        for (const [name, el] of [["decrement", decrement], ["increment", increment], ["reset", reset]]) {
            console.log(`[probe] ${name} ${el.get("SCREENPOSITION")} ${el.get("RASTERSIZE")}`);
        }
        console.log(`[probe] window ${window.get("SCREENPOSITION")} ${window.get("RASTERSIZE")}`);
        for (const [name, el] of [["buttons", buttons], ["reset", reset], ["body", body]]) {
            console.log(`[probe] ${name} size=${el.get("SIZE")} raster=${el.get("RASTERSIZE")} expand=${el.get("EXPAND")} client=${el.get("CLIENTSIZE")}`);
        }
    }, 300);
}

process.on("SIGINT", () => gui.quit(0));
process.on("SIGTERM", () => gui.quit(0));

gui.run({ interval: Number(process.env.PUMP_MS || 8) }).then((code) => process.exit(code));
