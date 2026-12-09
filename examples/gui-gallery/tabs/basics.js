"use strict";

const gui = require("gui-iup");

const { h } = gui;

const title = "Basics & Inputs";

function initialState() {
    return {
        clickCount: 0,
        textInput: "Hello from onde!",
        passwordInput: "secret123",
        notes: "Multi-line native text editor.\nTry typing here or switching tabs above.",
        featureEnabled: true,
        radioChoice: "Medium",
    };
}

function update(model, msg) {
    switch (msg.type) {
        case "click":
            return {
                ...model,
                clickCount: model.clickCount + 1,
                status: `Primary button clicked (${model.clickCount + 1})`,
            };
        case "text":
            return {
                ...model,
                textInput: msg.value,
                status: `Text changed (${msg.value.length} chars)`,
            };
        case "password":
            return {
                ...model,
                passwordInput: msg.value,
                status: `Password length: ${msg.value.length}`,
            };
        case "notes":
            return { ...model, notes: msg.value };
        case "toggle":
            return {
                ...model,
                featureEnabled: msg.checked,
                status: `Checkbox is now ${msg.checked ? "checked" : "unchecked"}`,
            };
        case "radio":
            return {
                ...model,
                radioChoice: msg.choice,
                status: `Radio selected: ${msg.choice}`,
            };
        default:
            return null;
    }
}

function view(model, ctx) {
    return h.vbox({ tabTitle: title, gap: 10, margin: "12x12", expand: "yes" }, [
        h.frame(
            { title: "Buttons, Labels & Links", margin: "10x10", expand: "horizontal" },
            h.vbox({ gap: 8, expand: "horizontal" }, [
                h.hbox({ gap: 8, expand: "horizontal" }, [
                    h.button(`Clicked ${model.clickCount}×`, {
                        size: "120x30",
                        tip: "Click to increment counter",
                        onClick: () => ctx.send({ type: "click" }),
                    }),
                    h.button("Disabled", { size: "96x30", active: false }),
                    h.fill(),
                    h.link("https://github.com/gen2brain/iup-go", "IUP 4.1.0 Project ↗", {
                        onClick: () =>
                            ctx.send({ type: "status", text: "Link clicked: iup-go" }),
                    }),
                ]),
                h.separator(),
                h.hbox({ gap: 16, expand: "horizontal" }, [
                    h.toggle("Enable feature", {
                        checked: model.featureEnabled,
                        onChange: (ev) =>
                            ctx.send({ type: "toggle", checked: ev.target.checked }),
                    }),
                    h.label("Size preset:"),
                    h.radio(
                        h.hbox({ gap: 10 }, [
                            h.toggle("Small", {
                                checked: model.radioChoice === "Small",
                                onChange: (ev) =>
                                    ev.target.checked &&
                                    ctx.send({ type: "radio", choice: "Small" }),
                            }),
                            h.toggle("Medium", {
                                checked: model.radioChoice === "Medium",
                                onChange: (ev) =>
                                    ev.target.checked &&
                                    ctx.send({ type: "radio", choice: "Medium" }),
                            }),
                            h.toggle("Large", {
                                checked: model.radioChoice === "Large",
                                onChange: (ev) =>
                                    ev.target.checked &&
                                    ctx.send({ type: "radio", choice: "Large" }),
                            }),
                        ]),
                    ),
                ]),
            ]),
        ),
        h.frame(
            { title: "Text Inputs", margin: "10x10", expand: "yes" },
            h.vbox({ gap: 8, expand: "yes" }, [
                h.grid({ columns: 2, gapcol: 10, gaplin: 8, expand: "horizontal" }, [
                    h.label("Single-line:"),
                    h.text({
                        value: model.textInput,
                        placeholder: "Type anything...",
                        expand: "horizontal",
                        onChange: (ev) =>
                            ctx.send({ type: "text", value: ev.target.value }),
                    }),
                    h.label("Password:"),
                    h.text({
                        value: model.passwordInput,
                        password: true,
                        expand: "horizontal",
                        onChange: (ev) =>
                            ctx.send({ type: "password", value: ev.target.value }),
                    }),
                    h.label("Read-only:"),
                    h.text({
                        value: `IUP ${gui.version()} · ${process.platform} (${process.arch})`,
                        readonly: true,
                        expand: "horizontal",
                    }),
                ]),
                h.label("Multi-line editor:"),
                h.text({
                    multiline: true,
                    value: model.notes,
                    expand: "yes",
                    size: "x90",
                    onChange: (ev) => ctx.send({ type: "notes", value: ev.target.value }),
                }),
            ]),
        ),
    ]);
}

module.exports = { title, initialState, update, view };
