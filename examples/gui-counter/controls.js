"use strict";

// Showcases inline closure handlers and Tier-1 controls from @onde/gui-iup.
//
//   ./target/release/onde examples/gui-counter/controls.js

const gui = require("onde:plugin/@onde/gui-iup");

const status = gui.label("Ready", { expand: "horizontal" });

const nameInput = gui.text({
    placeholder: "Enter your name",
    expand: "horizontal",
    onChange: (ev) => {
        status.title = `Hello, ${ev.target.value || "world"}!`;
    },
});

const meter = gui.progress({ min: 0, max: 100, value: 40, expand: "horizontal" });

const range = gui.slider({
    min: 0,
    max: 100,
    value: 40,
    expand: "horizontal",
    onChange: (ev) => {
        const val = Math.round(Number(ev.target.value));
        meter.value = String(val);
        status.title = `Progress: ${val}%`;
    },
});

const toggle = gui.toggle("Enable slider", {
    checked: true,
    onChange: (ev) => {
        range.active = ev.target.checked;
        status.title = ev.target.checked ? "Slider enabled" : "Slider disabled";
    },
});

const items = ["Apple", "Banana", "Cherry"];
const picker = gui.list({
    items,
    dropdown: true,
    value: "1",
    expand: "horizontal",
    onChange: (ev) => {
        const idx = Number(ev.target.value) - 1;
        status.title = `Selected: ${items[idx] || "(none)"}`;
    },
});

const fileMenu = gui.menu([
    gui.submenu(
        "File",
        gui.menu([
            gui.item("Reset", {
                onClick: () => {
                    nameInput.value = "";
                    range.value = "40";
                    meter.value = "40";
                    toggle.checked = true;
                    range.active = true;
                    status.title = "Reset";
                },
            }),
            gui.menuSeparator(),
            gui.item("Quit", { onClick: () => gui.quit(0) }),
        ]),
    ),
]);

const controlsTab = gui.vbox([nameInput, toggle, range, meter, picker], {
    gap: 8,
    margin: "8x8",
    tabTitle: "Controls",
});

const aboutTab = gui.vbox(
    [
        gui.label(`onde + IUP ${gui.version()}`, {
            align: "center",
            expand: "horizontal",
        }),
    ],
    { margin: "12x12", tabTitle: "About" },
);

const win = gui.dialog({
    title: "Tier-1 Controls",
    size: "320x220",
    margin: "10x10",
    menu: fileMenu,
    children: [gui.tabs([controlsTab, aboutTab], { expand: "yes" }), status],
});

gui.show(win);
gui.run().then((code) => process.exit(code));
