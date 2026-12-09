"use strict";

const gui = require("gui-iup");

const { h } = gui;

const title = "Colors";

function initialState() {
    return {
        rgb: "37 99 235",
    };
}

function update(model, msg) {
    switch (msg.type) {
        case "color":
            return {
                ...model,
                rgb: msg.rgb,
                status: `Color (${msg.source}): rgb(${msg.rgb})`,
            };
        default:
            return null;
    }
}

function view(model, ctx, { runColorDialog }) {
    return h.vbox({ tabTitle: title, gap: 12, margin: "12x12", expand: "yes" }, [
        h.hbox({ gap: 14, expand: "yes" }, [
            h.frame(
                { title: "ColorBrowser (HSI Wheel)", margin: "10x10" },
                h.colorBrowser({
                    rgb: model.rgb,
                    size: "240x240",
                    onChange: (ev) =>
                        ctx.send({
                            type: "color",
                            rgb: ev.target.rgb,
                            source: "colorBrowser",
                        }),
                }),
            ),
            h.vbox({ gap: 10, expand: "yes" }, [
                h.frame(
                    { title: "ColorBar Palette", margin: "10x10", expand: "horizontal" },
                    h.colorBar({
                        orientation: "horizontal",
                        numCells: 16,
                        numParts: 2,
                        squared: true,
                        size: "260x64",
                        expand: "horizontal",
                        onSelect: (ev) => {
                            const cellRgb = ev.target
                                ? ev.target.getId("CELL", ev.cell)
                                : null;
                            if (cellRgb) {
                                ctx.send({
                                    type: "color",
                                    rgb: cellRgb,
                                    source: `colorBar #${ev.cell}`,
                                });
                            }
                        },
                    }),
                ),
                h.frame(
                    { title: "Live Swatch (BackgroundBox)", margin: "10x10", expand: "yes" },
                    h.vbox({ gap: 8, expand: "yes" }, [
                        h.backgroundBox(
                            { bgColor: model.rgb, border: true, expand: "yes", size: "x80" },
                            h.vbox({ margin: "12x12" }, [h.space({ size: "1x1" })]),
                        ),
                        h.hbox({ gap: 8, expand: "horizontal" }, [
                            h.label(`Selected RGB: ${model.rgb}`, {
                                font: "Menlo, 12",
                                size: "200x",
                                expand: "horizontal",
                            }),
                            h.button("System Color Picker...", {
                                onClick: runColorDialog,
                            }),
                        ]),
                    ]),
                ),
            ]),
        ]),
    ]);
}

module.exports = { title, initialState, update, view };
