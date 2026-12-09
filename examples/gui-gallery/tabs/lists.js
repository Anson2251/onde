"use strict";

const gui = require("gui-iup");

const { h } = gui;

const title = "Lists & Ranges";

function initialState() {
    return {
        dropdownIndex: "1",
        listIndex: "2",
        sliderVal: 45,
        verticalSliderVal: 60,
        marquee: false,
        dialVal: 0,
        dateValue: "2026/12/09",
        calendarValue: "2026/12/09",
    };
}

function update(model, msg) {
    switch (msg.type) {
        case "dropdown":
            return {
                ...model,
                dropdownIndex: msg.value,
                status: `Dropdown item #${msg.value}`,
            };
        case "list":
            return {
                ...model,
                listIndex: msg.value,
                status: `Listbox item #${msg.value}`,
            };
        case "slider":
            return {
                ...model,
                sliderVal: msg.value,
                status: `Slider & Progress: ${Math.round(msg.value)}%`,
            };
        case "vslider":
            return {
                ...model,
                verticalSliderVal: msg.value,
                status: `Vertical slider: ${Math.round(msg.value)}`,
            };
        case "marquee":
            return {
                ...model,
                marquee: msg.checked,
                status: `Progress marquee ${msg.checked ? "ON" : "OFF"}`,
            };
        case "dial":
            return {
                ...model,
                dialVal: msg.value,
                status: `Dial angle: ${msg.value.toFixed(2)}`,
            };
        case "date":
            return {
                ...model,
                dateValue: msg.value,
                status: `DatePick: ${msg.value}`,
            };
        case "calendar":
            return {
                ...model,
                calendarValue: msg.value,
                status: `Calendar: ${msg.value}`,
            };
        default:
            return null;
    }
}

function view(model, ctx) {
    return h.vbox({ tabTitle: title, gap: 10, margin: "12x12", expand: "yes" }, [
        h.hbox({ gap: 12, expand: "horizontal" }, [
            h.frame(
                { title: "Lists & Dropdown", margin: "10x10", expand: "yes" },
                h.vbox({ gap: 8, expand: "yes" }, [
                    h.hbox({ gap: 8, expand: "horizontal" }, [
                        h.label("Theme:"),
                        h.list({
                            dropdown: true,
                            items: ["System", "Light", "Dark", "High Contrast"],
                            value: model.dropdownIndex,
                            expand: "horizontal",
                            onChange: (ev) =>
                                ctx.send({ type: "dropdown", value: ev.target.value }),
                        }),
                    ]),
                    h.list({
                        items: [
                            "aarch64-apple-darwin",
                            "x86_64-apple-darwin",
                            "x86_64-unknown-linux-gnu",
                            "aarch64-unknown-linux-gnu",
                            "x86_64-pc-windows-msvc",
                        ],
                        value: model.listIndex,
                        expand: "yes",
                        size: "x110",
                        onChange: (ev) =>
                            ctx.send({ type: "list", value: ev.target.value }),
                        onDblClick: (ev) =>
                            ctx.send({
                                type: "status",
                                text: `Double-clicked list row #${ev.index}`,
                            }),
                    }),
                ]),
            ),
            h.frame(
                { title: "Date & Calendar", margin: "10x10", expand: "yes" },
                h.vbox({ gap: 8, expand: "yes" }, [
                    h.hbox({ gap: 8, expand: "horizontal" }, [
                        h.label("DatePick:"),
                        h.datePick({
                            value: model.dateValue,
                            onChange: (ev) =>
                                ctx.send({ type: "date", value: ev.target.value }),
                        }),
                    ]),
                    h.calendar({
                        value: model.calendarValue,
                        onChange: (ev) =>
                            ctx.send({ type: "calendar", value: ev.target.value }),
                    }),
                ]),
            ),
        ]),
        h.frame(
            { title: "Sliders, Progress & Dial", margin: "10x10", expand: "horizontal" },
            h.hbox({ gap: 16, expand: "horizontal" }, [
                h.vbox({ gap: 8, expand: "horizontal" }, [
                    h.hbox({ gap: 8, expand: "horizontal" }, [
                        h.label(`Value: ${Math.round(model.sliderVal)}%`, { size: "88x" }),
                        h.slider({
                            min: 0,
                            max: 100,
                            value: model.sliderVal,
                            expand: "horizontal",
                            onChange: (ev) =>
                                ctx.send({
                                    type: "slider",
                                    value: Number(ev.target.value),
                                }),
                        }),
                    ]),
                    h.progress({
                        min: 0,
                        max: 100,
                        value: model.sliderVal,
                        marquee: model.marquee,
                        expand: "horizontal",
                    }),
                    h.toggle("Marquee (indeterminate)", {
                        checked: model.marquee,
                        onChange: (ev) =>
                            ctx.send({ type: "marquee", checked: ev.target.checked }),
                    }),
                ]),
                h.vbox({ gap: 4, align: "center" }, [
                    h.label("Vertical"),
                    h.slider({
                        orientation: "vertical",
                        min: 0,
                        max: 100,
                        value: model.verticalSliderVal,
                        size: "x80",
                        onChange: (ev) =>
                            ctx.send({
                                type: "vslider",
                                value: Number(ev.target.value),
                            }),
                    }),
                ]),
                h.vbox({ gap: 4, align: "center" }, [
                    h.label(`Dial (${model.dialVal.toFixed(1)})`),
                    h.dial({
                        orientation: "circular",
                        size: "72x72",
                        density: 0.2,
                        onChange: (ev) =>
                            ctx.send({ type: "dial", value: Number(ev.target.value) }),
                    }),
                ]),
            ]),
        ),
    ]);
}

module.exports = { title, initialState, update, view };
