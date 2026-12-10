"use strict";

// Interactive Widget Gallery for @onde/gui-iup.
//
// Showcases all 48 wrapped IUP 4.1.0 widgets organized by category in `h.tabs`,
// with each tab implemented in its own module under `./tabs/`.

const gui = require("gui-iup");

const basicsTab = require("./tabs/basics");
const listsTab = require("./tabs/lists");
const dataTab = require("./tabs/data");
const colorsTab = require("./tabs/colors");
const layoutsTab = require("./tabs/layouts");
const systemTab = require("./tabs/system");
const surfaceTab = require("./tabs/surface");

const { h } = gui;

const TABS = [basicsTab, listsTab, dataTab, colorsTab, layoutsTab, systemTab, surfaceTab];
const TAB_NAMES = TABS.map((tab) => tab.title);

function buildMenuBar(ctx, actions) {
    return h.menu([
        h.submenu(
            "File",
            h.menu([
                h.item("Open File...", {
                    onClick: () => actions.runFileDialog("open", "Open File"),
                }),
                h.item("Pick Color...", { onClick: actions.runColorDialog }),
                h.item("Pick Font...", { onClick: actions.runFontDialog }),
                h.menuSeparator(),
                h.item("Quit Gallery", {
                    onClick: () => {
                        actions.cleanup();
                        ctx.quit(0);
                    },
                }),
            ]),
        ),
        h.submenu(
            "Help",
            h.menu([
                h.item("About @onde/gui-iup", {
                    onClick: () =>
                        actions.runMessageDialog(
                            "info",
                            "ok",
                            "About Widget Gallery",
                            `onde native GUI plugin\nIUP ${gui.version()} · 48 wrapped widgets`,
                        ),
                }),
            ]),
        ),
    ]);
}

function createGalleryApp(options = {}) {
    const treeRef = { current: null };
    let app = null;
    const systemActions = systemTab.createActions(() => app);

    app = gui.app({
        show: options.show !== false,
        quitOnLastWindow: options.quitOnLastWindow !== false,
        handleSignals: options.handleSignals !== false,

        init: () =>
            Object.assign(
                {},
                ...TABS.map((tab) => tab.initialState()),
                { status: "Welcome to the @onde/gui-iup Widget Gallery (48 native widgets)" },
            ),

        update(model, msg) {
            if (msg.type === "status") {
                return { ...model, status: msg.text };
            }
            for (const tab of TABS) {
                const next = tab.update(model, msg, systemActions);
                if (next !== null) return next;
            }
            return model;
        },

        onClose() {
            systemActions.cleanup();
        },

        view(model, ctx) {
            return h.dialog(
                {
                    title: "@onde/gui-iup — Widget Gallery",
                    size: "760x560",
                    minSize: "680x500",
                    margin: "12x12",
                    menu: buildMenuBar(ctx, systemActions),
                },
                [
                    h.vbox({ gap: 8, expand: "yes" }, [
                        h.hbox({ gap: 8, expand: "horizontal" }, [
                            h.label("Widget Gallery", { font: "Helvetica, Bold 18" }),
                            h.fill(),
                            h.label(`IUP ${gui.version()} · 50 Widgets`, {
                                font: "Helvetica, 12",
                                align: "right",
                            }),
                        ]),
                        h.tabs(
                            {
                                expand: "yes",
                                onTabChange: (ev) =>
                                    ctx.send({
                                        type: "status",
                                        text: `Switched to tab: ${TAB_NAMES[ev.index] || ev.index}`,
                                    }),
                            },
                            [
                                basicsTab.view(model, ctx),
                                listsTab.view(model, ctx),
                                dataTab.view(model, ctx, { treeRef }),
                                colorsTab.view(model, ctx, {
                                    runColorDialog: systemActions.runColorDialog,
                                }),
                                layoutsTab.view(model, ctx),
                                systemTab.view(model, ctx, systemActions),
                                surfaceTab.view(model, ctx),
                            ],
                        ),
                        h.separator(),
                        h.hbox({ gap: 8, expand: "horizontal" }, [
                            h.label(`Status: ${model.status}`, {
                                font: "Menlo, 11",
                                expand: "horizontal",
                            }),
                            h.button("Quit", {
                                size: "64x24",
                                onClick: () => {
                                    systemActions.cleanup();
                                    ctx.quit(0);
                                },
                            }),
                        ]),
                    ]),
                ],
            );
        },
    });

    if (options.show === false) {
        app.mount.root.map();
    }
    dataTab.populateTree(treeRef.current);

    return app;
}

if (require.main === module) {
    const app = createGalleryApp();
    app.done.then((code) => process.exit(code));
}

module.exports = { createGalleryApp };
