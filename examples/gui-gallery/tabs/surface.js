"use strict";

const gui = require("gui-iup");

const { h } = gui;

const title = "Canvas & Surface";

// Standard 24x24 Lucide-style SVG path strings (rendered via IupDrawPathSetSvg)
const ICONS = {
    rocket: "M4.5 16.5c-1.5 1.26-2 5-2 5s3.74-.5 5-2c.71-.84.7-2.13-.09-2.91a2.18 2.18 0 0 0-2.91-.09zM12 15l-3-3a22 22 0 0 1 2-3.95A12.88 12.88 0 0 1 22 2c0 2.72-.78 7.5-6 11a22.35 22.35 0 0 1-4 2z",
    bolt: "M13 2L3 14h9l-1 8 10-12h-9l1-8z",
    trash: "M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14",
    sun: "M12 7a5 5 0 1 0 0 10 5 5 0 0 0 0-10z",
};

// GTK-style CSS resource using #name, .class, var(--sys-*), and @media (prefers-color-scheme)
const GALLERY_CSS = `
    :root {
        --gallery-card-shadow: rgba(0, 0, 0, 0.06);
        --gallery-spark: #2563eb;
    }
    @media (prefers-color-scheme: dark) {
        :root {
            --gallery-spark: #60a5fa;
        }
    }

    #deploy-btn {
        background: linear-gradient(180deg, var(--sys-accent), var(--sys-accent-hover));
        color: var(--sys-accent-fg);
        border: 1px solid var(--sys-accent-active);
        border-radius: 8px;
        padding: 8px 16px;
        gap: 8px;
        font-weight: bold;
        cursor: pointer;
    }
    #deploy-btn:hover {
        background: var(--sys-accent-hover);
    }
    #deploy-btn:active {
        background: var(--sys-accent-active);
    }

    .btn-secondary {
        background: var(--sys-surface);
        color: var(--sys-surface-fg);
        border: 1px solid var(--sys-border-strong);
        border-radius: var(--sys-radius);
        padding: 8px 14px;
        cursor: pointer;
    }
    .btn-secondary:hover {
        background: var(--sys-hover-bg);
    }
    .btn-secondary:active {
        background: var(--sys-active-bg);
    }

    .btn-danger {
        background: var(--sys-danger);
        color: #ffffff;
        border-radius: var(--sys-radius);
        padding: 8px 14px;
        font-weight: bold;
        cursor: pointer;
    }
    .btn-danger:hover {
        opacity: 0.88;
    }
    .btn-danger:disabled {
        opacity: 0.45;
        cursor: not-allowed;
    }

    .chip {
        background: var(--sys-surface);
        color: var(--sys-surface-fg);
        border: 1px solid var(--sys-border);
        border-radius: 9999px;
        padding: 5px 14px;
        font-size: 12px;
        cursor: pointer;
    }
    .chip:hover {
        background: var(--sys-hover-bg);
    }
    .chip:checked {
        background: var(--sys-accent);
        color: var(--sys-accent-fg);
        border: 1px solid var(--sys-accent);
    }
    .chip:checked:hover {
        background: var(--sys-accent-hover);
    }

    .metric-card {
        background: var(--sys-surface);
        color: var(--sys-surface-fg);
        border: 1px solid var(--sys-border);
        border-radius: 10px;
        padding: 10px 14px;
        cursor: pointer;
    }
    .metric-card:hover {
        border: 1px solid var(--sys-accent);
    }
`;

let cssRegistered = false;
function ensureCssLoaded() {
    if (cssRegistered) return;
    cssRegistered = true;
    gui.theme.addCss(GALLERY_CSS);
}

// Shared reactive CSS-in-JS style object (mutating it repaints every surface using it)
const REACTIVE_ACCENTS = ["#6366f1", "#10b981", "#f59e0b", "#ec4899"];
const sharedReactiveStyle = gui.reactiveStyle({
    background: REACTIVE_ACCENTS[0],
    color: "#ffffff",
    borderRadius: 8,
    padding: "8px 16px",
    fontWeight: "bold",
    cursor: "pointer",
    ":hover": { opacity: 0.9 },
});

const SPARK_SERIES = [18, 26, 22, 35, 31, 48, 44, 62, 58, 74, 71, 86];

function initialState() {
    return {
        surfaceDeploys: 0,
        chips: { autoSave: true, telemetry: false, beta: true },
        appearance: "system",
        reactiveColorIdx: 0,
        reactivePill: false,
        customSwitchOn: true,
        canvasDots: [
            { x: 42, y: 34, color: "#3b82f6" },
            { x: 96, y: 52, color: "#10b981" },
            { x: 158, y: 38, color: "#f59e0b" },
        ],
    };
}

function update(model, msg) {
    switch (msg.type) {
        case "surfaceDeploy":
            return {
                ...model,
                surfaceDeploys: model.surfaceDeploys + 1,
                status: `Surface #deploy-btn clicked (${model.surfaceDeploys + 1})`,
            };
        case "surfaceChip":
            return {
                ...model,
                chips: { ...model.chips, [msg.key]: msg.checked },
                status: `Chip "${msg.key}" → ${msg.checked ? "ON" : "OFF"}`,
            };
        case "surfaceAppearance":
            gui.theme.appearance = msg.mode;
            return {
                ...model,
                appearance: msg.mode,
                status: `gui.theme.appearance = "${msg.mode}" (isDark=${gui.theme.isDark})`,
            };
        case "surfaceCycleReactive": {
            const nextIdx = (model.reactiveColorIdx + 1) % REACTIVE_ACCENTS.length;
            const nextColor = REACTIVE_ACCENTS[nextIdx];
            // Mutate reactive CSS-in-JS Proxy directly — repaints subscribed surfaces automatically!
            sharedReactiveStyle.background = nextColor;
            return {
                ...model,
                reactiveColorIdx: nextIdx,
                status: `Mutated reactiveStyle.background = "${nextColor}"`,
            };
        }
        case "surfaceTogglePill": {
            const nextPill = !model.reactivePill;
            sharedReactiveStyle.borderRadius = nextPill ? "9999px" : 8;
            return {
                ...model,
                reactivePill: nextPill,
                status: `Mutated reactiveStyle.borderRadius = ${nextPill ? '"9999px"' : "8"}`,
            };
        }
        case "surfaceSwitch":
            return {
                ...model,
                customSwitchOn: !model.customSwitchOn,
                status: `Custom onPaint switch → ${!model.customSwitchOn ? "ON" : "OFF"}`,
            };
        case "canvasDot": {
            const palette = ["#3b82f6", "#10b981", "#f59e0b", "#ec4899", "#8b5cf6"];
            const color = palette[model.canvasDots.length % palette.length];
            const nextDots = [...model.canvasDots.slice(-49), { x: msg.x, y: msg.y, color }];
            return {
                ...model,
                canvasDots: nextDots,
                status: `Canvas dot at (${msg.x}, ${msg.y}) · ${nextDots.length} dots`,
            };
        }
        case "canvasClear":
            return {
                ...model,
                canvasDots: [],
                status: "Canvas cleared",
            };
        default:
            return null;
    }
}

function view(model, ctx) {
    ensureCssLoaded();

    return h.vbox({ tabTitle: title, gap: 10, margin: "12x12", expand: "yes" }, [
        h.frame(
            { title: "CSS Stylesheet (#name & .class) + System Theme (--sys-*)", margin: "10x10", expand: "horizontal" },
            h.vbox({ gap: 10, expand: "horizontal" }, [
                h.hbox({ gap: 10, expand: "horizontal" }, [
                    h.surface(`Deploy (${model.surfaceDeploys})`, {
                        name: "deploy-btn",
                        icon: { svg: ICONS.rocket, size: 15 },
                        onClick: () => ctx.send({ type: "surfaceDeploy" }),
                    }),
                    h.surface("Secondary", {
                        className: "btn-secondary",
                        icon: { svg: ICONS.bolt, size: 14 },
                        onClick: () => ctx.send({ type: "status", text: "Secondary surface clicked" }),
                    }),
                    h.surface("Delete", {
                        className: "btn-danger",
                        icon: { svg: ICONS.trash, size: 14 },
                        onClick: () => ctx.send({ type: "status", text: "Danger surface clicked" }),
                    }),
                    h.surface("Disabled", {
                        className: "btn-danger",
                        disabled: true,
                    }),
                ]),
                h.hbox({ gap: 8, expand: "horizontal" }, [
                    h.label("Chips:"),
                    h.surface("Auto-save", {
                        className: "chip",
                        checkable: true,
                        checked: model.chips.autoSave,
                        onChange: (ev) =>
                            ctx.send({ type: "surfaceChip", key: "autoSave", checked: ev.checked }),
                    }),
                    h.surface("Telemetry", {
                        className: "chip",
                        checkable: true,
                        checked: model.chips.telemetry,
                        onChange: (ev) =>
                            ctx.send({ type: "surfaceChip", key: "telemetry", checked: ev.checked }),
                    }),
                    h.surface("Beta", {
                        className: "chip",
                        checkable: true,
                        checked: model.chips.beta,
                        onChange: (ev) =>
                            ctx.send({ type: "surfaceChip", key: "beta", checked: ev.checked }),
                    }),
                    h.fill(),
                    h.label("Theme:"),
                    ...["system", "light", "dark"].map((mode) =>
                        h.surface(mode[0].toUpperCase() + mode.slice(1), {
                            className: "chip",
                            checkable: true,
                            checked: model.appearance === mode,
                            onClick: () => ctx.send({ type: "surfaceAppearance", mode }),
                        }),
                    ),
                ]),
            ]),
        ),
        h.hbox({ gap: 10, expand: "yes" }, [
            h.frame(
                { title: "Reactive Style Proxy & Custom onPaint", margin: "10x10", expand: "yes" },
                h.vbox({ gap: 10, expand: "yes" }, [
                    h.hbox({ gap: 8, expand: "horizontal" }, [
                        h.surface("Shared Reactive A", {
                            style: sharedReactiveStyle,
                            onClick: () => ctx.send({ type: "surfaceCycleReactive" }),
                        }),
                        h.surface("Shared Reactive B", {
                            style: sharedReactiveStyle,
                            onClick: () => ctx.send({ type: "surfaceTogglePill" }),
                        }),
                    ]),
                    h.hbox({ gap: 12, expand: "horizontal" }, [
                        h.label("Custom Toggle Switch:"),
                        h.surface({
                            size: "52x28",
                            checkable: true,
                            checked: model.customSwitchOn,
                            style: { cursor: "pointer" },
                            onClick: () => ctx.send({ type: "surfaceSwitch" }),
                            onPaint(g, info) {
                                const on = info.state.checked;
                                const accent = info.theme.getVar("--sys-accent") || "#2563eb";
                                g.fillStyle = on ? accent : "#94a3b8";
                                g.fillRoundRect(0, 0, info.width, info.height, info.height / 2);
                                const knob = info.height - 6;
                                const kx = on ? info.width - knob - 3 : 3;
                                g.fillStyle = "#ffffff";
                                g.fillEllipse(kx, 3, knob, knob);
                            },
                        }),
                    ]),
                    h.surface({
                        className: "metric-card",
                        size: "240x78",
                        expand: "horizontal",
                        onClick: () =>
                            ctx.send({ type: "status", text: "Sparkline metric card clicked" }),
                        onPaint(g, info) {
                            const spark = info.theme.getVar("--gallery-spark") || "#2563eb";
                            const fg = info.theme.getVar("--sys-surface-fg") || "#111111";
                            const muted = info.theme.getVar("--sys-muted-fg") || "#64748b";
                            g.font = "Helvetica, Bold 12";
                            g.fillStyle = fg;
                            g.fillText("Frame Budget", 12, 8);
                            g.font = "Menlo, 11";
                            g.fillStyle = muted;
                            g.fillText("0.28 ms avg", 12, 24);

                            // Draw sparkline on the right half
                            const sx = Math.max(110, Math.floor(info.width * 0.42));
                            const sw = info.width - sx - 14;
                            const sy = 14;
                            const sh = info.height - 28;
                            if (sw > 20 && sh > 10) {
                                g.strokeStyle = spark;
                                g.lineWidth = 2;
                                g.lineStyle = "solid";
                                const stepX = sw / (SPARK_SERIES.length - 1);
                                for (let i = 1; i < SPARK_SERIES.length; i++) {
                                    const x1 = sx + (i - 1) * stepX;
                                    const y1 = sy + sh - (SPARK_SERIES[i - 1] / 100) * sh;
                                    const x2 = sx + i * stepX;
                                    const y2 = sy + sh - (SPARK_SERIES[i] / 100) * sh;
                                    g.line(x1, y1, x2, y2);
                                }
                            }
                        },
                    }),
                ]),
            ),
            h.frame(
                { title: "Raw h.canvas (Click to Paint Dots)", margin: "10x10", expand: "yes" },
                h.vbox({ gap: 8, expand: "yes" }, [
                    h.canvas({
                        size: "220x150",
                        expand: "yes",
                        cursor: "crosshair",
                        onPointerDown: (ev) =>
                            ev.button === 1 &&
                            ctx.send({ type: "canvasDot", x: ev.x, y: ev.y }),
                        onDraw(g, ev) {
                            g.linearGradient(0, 0, ev.width, ev.height, 135, [
                                { offset: 0, color: "#0f172a" },
                                { offset: 1, color: "#1e293b" },
                            ]);
                            g.strokeStyle = "rgba(148, 163, 184, 0.25)";
                            g.lineWidth = 1;
                            g.strokeRect(0, 0, ev.width, ev.height);

                            for (const dot of model.canvasDots) {
                                g.fillStyle = dot.color;
                                g.fillEllipse(dot.x - 8, dot.y - 8, 16, 16);
                            }

                            g.font = "Menlo, 11";
                            g.fillStyle = "#cbd5e1";
                            g.fillText(`Click anywhere (${model.canvasDots.length} dots)`, 10, 8);
                        },
                    }),
                    h.hbox({ gap: 8, expand: "horizontal" }, [
                        h.button("Clear Canvas", {
                            onClick: () => ctx.send({ type: "canvasClear" }),
                        }),
                        h.fill(),
                        h.label(`${model.canvasDots.length} dots`),
                    ]),
                ]),
            ),
        ]),
    ]);
}

module.exports = { title, initialState, update, view };
