"use strict";

const gui = require("gui-iup");

const { h } = gui;

const title = "Dialogs & System";

function initialState() {
    return {
        timerRunning: false,
        timerTicks: 0,
    };
}

function createActions(getApp) {
    const popoverAnchorRef = { current: null };
    let activePopover = null;
    let activeTimer = null;
    let progressInterval = null;

    function stopTimer() {
        if (activeTimer) {
            activeTimer.run = false;
            activeTimer.destroy();
            activeTimer = null;
        }
    }

    function startTimer() {
        stopTimer();
        activeTimer = gui.timer(500, () => getApp().send({ type: "tick" }));
    }

    function stopProgressDemo() {
        if (progressInterval) {
            clearInterval(progressInterval);
            progressInterval = null;
        }
    }

    function cleanup() {
        stopTimer();
        stopProgressDemo();
        if (activePopover && !activePopover.destroyed) {
            activePopover.destroy();
            activePopover = null;
        }
    }

    function runFileDialog(type, dialogTitle) {
        const dlg = gui.fileDialog({ type, title: dialogTitle });
        dlg.popup();
        const status = dlg.get("STATUS");
        const val = dlg.value;
        dlg.destroy();
        if (status === "-1" || !val) {
            getApp().send({ type: "status", text: `${dialogTitle}: cancelled` });
        } else {
            getApp().send({ type: "status", text: `${dialogTitle}: ${val}` });
        }
    }

    function runMessageDialog(type, buttons, dialogTitle, message) {
        const dlg = gui.messageDialog({ type, buttons, title: dialogTitle, message });
        dlg.popup();
        const resp = dlg.get("BUTTONRESPONSE");
        dlg.destroy();
        getApp().send({ type: "status", text: `MessageDialog (${type}) → button #${resp}` });
    }

    function runColorDialog() {
        const app = getApp();
        const current = app.getModel().rgb;
        const dlg = gui.colorDialog({
            title: "Choose Accent Color",
            value: current,
            showAlpha: true,
            showColorTable: true,
        });
        dlg.popup();
        const ok = dlg.get("STATUS") === "1";
        const val = dlg.value;
        dlg.destroy();
        if (ok && val) {
            app.send({ type: "color", rgb: val, source: "colorDialog" });
        } else {
            app.send({ type: "status", text: "ColorDialog: cancelled" });
        }
    }

    function runFontDialog() {
        const dlg = gui.fontDialog({
            title: "Choose Font",
            value: "Helvetica, 14",
            previewText: "The quick brown fox jumps over 0123456789",
        });
        dlg.popup();
        const ok = dlg.get("STATUS") === "1";
        const val = dlg.value;
        dlg.destroy();
        getApp().send({
            type: "status",
            text: ok && val ? `FontDialog: ${val}` : "FontDialog: cancelled",
        });
    }

    function runProgressDialog() {
        stopProgressDemo();
        const pdlg = gui.progressDialog({
            title: "Simulating Build",
            description: "Compiling bytecode...",
            totalCount: 20,
            count: 0,
            onCancel() {
                stopProgressDemo();
                pdlg.destroy();
                getApp().send({ type: "status", text: "ProgressDialog: cancelled by user" });
            },
        });
        pdlg.show();
        let step = 0;
        progressInterval = setInterval(() => {
            step += 1;
            if (pdlg.destroyed) {
                stopProgressDemo();
                return;
            }
            pdlg.count = step;
            pdlg.description = `Processing step ${step} / 20...`;
            if (step >= 20) {
                stopProgressDemo();
                pdlg.destroy();
                getApp().send({ type: "status", text: "ProgressDialog: completed 20 / 20 steps" });
            }
        }, 120);
    }

    function togglePopover() {
        if (!popoverAnchorRef.current) return;
        if (activePopover && !activePopover.destroyed) {
            activePopover.hide();
            activePopover.destroy();
            activePopover = null;
            getApp().send({ type: "status", text: "Popover hidden" });
            return;
        }
        const closeBtn = gui.button("Close", {
            onClick() {
                if (activePopover && !activePopover.destroyed) {
                    activePopover.hide();
                    activePopover.destroy();
                    activePopover = null;
                }
            },
        });
        const body = gui.vbox(
            [
                gui.label("Native Popover", { font: "Helvetica, Bold 13" }),
                gui.label("Anchored to the button below via IupPopover."),
                closeBtn,
            ],
            { gap: 8, margin: "12x12" },
        );
        activePopover = gui.popover(body, {
            anchor: popoverAnchorRef.current,
            placement: "bottom",
            arrow: true,
            autoHide: true,
        });
        activePopover.show();
        getApp().send({ type: "status", text: "Popover shown (anchored bottom)" });
    }

    return {
        popoverAnchorRef,
        runFileDialog,
        runMessageDialog,
        runColorDialog,
        runFontDialog,
        runProgressDialog,
        togglePopover,
        startTimer,
        stopTimer,
        cleanup,
    };
}

function update(model, msg, actions) {
    switch (msg.type) {
        case "toggleTimer":
            if (model.timerRunning) {
                actions.stopTimer();
                return {
                    ...model,
                    timerRunning: false,
                    status: `IupTimer stopped at ${model.timerTicks} ticks`,
                };
            }
            actions.startTimer();
            return {
                ...model,
                timerRunning: true,
                status: "IupTimer started (500ms interval)",
            };
        case "tick":
            return {
                ...model,
                timerTicks: model.timerTicks + 1,
                status: `IupTimer tick #${model.timerTicks + 1}`,
            };
        default:
            return null;
    }
}

function view(model, ctx, actions) {
    return h.vbox({ tabTitle: title, gap: 10, margin: "12x12", expand: "yes" }, [
        h.frame(
            { title: "Predefined Native OS Dialogs", margin: "10x10", expand: "horizontal" },
            h.grid({ columns: 3, gapcol: 8, gaplin: 8, expand: "horizontal" }, [
                h.button("Open File...", {
                    expand: "horizontal",
                    onClick: () => actions.runFileDialog("open", "Open File"),
                }),
                h.button("Save File...", {
                    expand: "horizontal",
                    onClick: () => actions.runFileDialog("save", "Save File"),
                }),
                h.button("Pick Folder...", {
                    expand: "horizontal",
                    onClick: () => actions.runFileDialog("dir", "Select Folder"),
                }),
                h.button("Info Alert", {
                    expand: "horizontal",
                    onClick: () =>
                        actions.runMessageDialog(
                            "info",
                            "ok",
                            "Information",
                            "Native macOS alert powered by IupMessageDlg.",
                        ),
                }),
                h.button("Yes / No Question", {
                    expand: "horizontal",
                    onClick: () =>
                        actions.runMessageDialog(
                            "question",
                            "yesNo",
                            "Confirm Action",
                            "Proceed with this sample confirmation?",
                        ),
                }),
                h.button("Warning Alert", {
                    expand: "horizontal",
                    onClick: () =>
                        actions.runMessageDialog(
                            "warning",
                            "okCancel",
                            "Heads Up",
                            "This is a native warning dialog.",
                        ),
                }),
                h.button("Color Picker...", {
                    expand: "horizontal",
                    onClick: actions.runColorDialog,
                }),
                h.button("Font Picker...", {
                    expand: "horizontal",
                    onClick: actions.runFontDialog,
                }),
                h.button("Progress Dialog", {
                    expand: "horizontal",
                    onClick: actions.runProgressDialog,
                }),
            ]),
        ),
        h.frame(
            { title: "Popover, Clipboard, Notify & Timer", margin: "10x10", expand: "yes" },
            h.vbox({ gap: 10, expand: "yes" }, [
                h.hbox({ gap: 8, expand: "horizontal" }, [
                    h.button("Toggle Popover", {
                        ref: actions.popoverAnchorRef,
                        onClick: actions.togglePopover,
                    }),
                    h.button("Copy to Clipboard", {
                        onClick() {
                            const clip = gui.clipboard();
                            clip.text = `onde gui-gallery (${new Date().toISOString()})`;
                            clip.destroy();
                            ctx.send({
                                type: "status",
                                text: "Copied timestamp to OS clipboard",
                            });
                        },
                    }),
                    h.button("Read Clipboard", {
                        onClick() {
                            const clip = gui.clipboard();
                            const val = clip.textAvailable ? clip.text : "(empty)";
                            clip.destroy();
                            ctx.send({ type: "status", text: `Clipboard: ${val}` });
                        },
                    }),
                    h.button("Send Notification", {
                        onClick() {
                            const n = gui.notify({
                                title: "onde Widget Gallery",
                                body: "Native desktop notification from IupNotify!",
                            });
                            n.show();
                            ctx.send({ type: "status", text: "Dispatched OS notification" });
                        },
                    }),
                ]),
                h.separator(),
                h.hbox({ gap: 10, expand: "horizontal" }, [
                    h.button(
                        model.timerRunning ? "Stop Native Timer" : "Start Native Timer (500ms)",
                        { onClick: () => ctx.send({ type: "toggleTimer" }) },
                    ),
                    h.label(`Ticks: ${model.timerTicks}`, {
                        font: "Menlo, 13",
                        expand: "horizontal",
                    }),
                ]),
            ]),
        ),
    ]);
}

module.exports = { title, initialState, createActions, update, view };
