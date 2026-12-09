"use strict";

const gui = require("gui-iup");

const { h } = gui;

const title = "Layouts";

function initialState() {
    return {
        zboxPage: 0,
        expanderOpen: true,
    };
}

function update(model, msg) {
    switch (msg.type) {
        case "zbox": {
            const next = (model.zboxPage + msg.delta + 3) % 3;
            return {
                ...model,
                zboxPage: next,
                status: `ZBox switched to Card ${next + 1} / 3`,
            };
        }
        case "expander":
            return {
                ...model,
                expanderOpen: msg.open,
                status: `Expander ${msg.open ? "opened" : "closed"}`,
            };
        default:
            return null;
    }
}

function view(model, ctx) {
    return h.vbox({ tabTitle: title, gap: 10, margin: "12x12", expand: "yes" }, [
        h.hbox({ gap: 10, expand: "horizontal" }, [
            h.frame(
                { title: "ZBox (Card Stack)", margin: "10x10", expand: "yes" },
                h.vbox({ gap: 8, expand: "yes" }, [
                    h.zbox({ valuePos: model.zboxPage, expand: "horizontal" }, [
                        h.backgroundBox(
                            { bgColor: "219 234 254", border: true },
                            h.label("Card 1 of 3 — Welcome", {
                                align: "center",
                                fgColor: "30 58 138",
                                font: "Helvetica, Bold 13",
                                size: "x48",
                                expand: "horizontal",
                            }),
                        ),
                        h.backgroundBox(
                            { bgColor: "209 250 229", border: true },
                            h.label("Card 2 of 3 — Configuration", {
                                align: "center",
                                fgColor: "6 95 70",
                                font: "Helvetica, Bold 13",
                                size: "x48",
                                expand: "horizontal",
                            }),
                        ),
                        h.backgroundBox(
                            { bgColor: "254 243 199", border: true },
                            h.label("Card 3 of 3 — Ready to Ship!", {
                                align: "center",
                                fgColor: "146 64 14",
                                font: "Helvetica, Bold 13",
                                size: "x48",
                                expand: "horizontal",
                            }),
                        ),
                    ]),
                    h.hbox({ gap: 8 }, [
                        h.button("← Prev", {
                            onClick: () => ctx.send({ type: "zbox", delta: -1 }),
                        }),
                        h.button("Next →", {
                            onClick: () => ctx.send({ type: "zbox", delta: 1 }),
                        }),
                    ]),
                ]),
            ),
            h.frame(
                { title: "MultiBox (Flow Wrap)", margin: "10x10", expand: "yes" },
                h.multiBox({ orientation: "horizontal", gapHoriz: 6, gapVert: 6, expand: "yes" }, [
                    h.button("QuickJS"),
                    h.button("FFI"),
                    h.button("IUP 4.1"),
                    h.button("MVU"),
                    h.button("Cocoa"),
                    h.button("Bundled"),
                ]),
            ),
        ]),
        h.expander(
            {
                title: "Expander (Collapsible Disclosure Panel)",
                state: model.expanderOpen ? "open" : "close",
                barPosition: "top",
                expand: "horizontal",
                onOpenClose: (ev) => ctx.send({ type: "expander", open: ev.open }),
            },
            h.hbox({ gap: 10, margin: "8x8", expand: "horizontal" }, [
                h.sbox(
                    { direction: "east", showGrip: true },
                    h.frame(
                        { title: "SBox (Drag East Edge)", margin: "8x8" },
                        h.label("Resizable sidebar pane"),
                    ),
                ),
                h.frame(
                    { title: "CBox (Absolute Coordinates)", margin: "6x6", expand: "yes" },
                    h.cbox({ size: "220x64" }, [
                        h.label("(8, 6)", { cx: 8, cy: 6 }),
                        h.label("(96, 30)", { cx: 96, cy: 30 }),
                    ]),
                ),
            ]),
        ),
        h.frame(
            { title: "DetachBox (Drag Grip to Undock into Floating Window)", margin: "8x8", expand: "horizontal" },
            h.detachBox(
                {
                    orientation: "vertical",
                    showGrip: true,
                    restoreWhenClosed: true,
                    onDetached: (ev) =>
                        ctx.send({
                            type: "status",
                            text: `DetachBox detached at (${ev.x}, ${ev.y})`,
                        }),
                    onRestored: () =>
                        ctx.send({ type: "status", text: "DetachBox restored" }),
                },
                h.scroll(
                    { size: "x56", expand: "horizontal" },
                    h.hbox({ gap: 8, margin: "6x6" }, [
                        h.label("Scrollable & detachable toolbar:"),
                        h.button("Action A", {
                            onClick: () =>
                                ctx.send({ type: "status", text: "Toolbar Action A" }),
                        }),
                        h.button("Action B", {
                            onClick: () =>
                                ctx.send({ type: "status", text: "Toolbar Action B" }),
                        }),
                        h.space({ size: "12x1" }),
                        h.button("Action C", {
                            onClick: () =>
                                ctx.send({ type: "status", text: "Toolbar Action C" }),
                        }),
                    ]),
                ),
            ),
        ),
    ]);
}

module.exports = { title, initialState, update, view };
