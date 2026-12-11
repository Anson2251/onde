const ink = "#000000";
const muted = "#6b665d";
const paper = "#f4f1ea";
const rule = "#cfcdc7";

export default {
    name: "onde-light",
    type: "light",
    colors: {
        background: paper,
        foreground: ink,
        "editor.background": paper,
        "editor.foreground": ink,
        "editorLineNumber.foreground": muted,
        "editorLineNumber.activeForeground": ink,
        "editor.selectionBackground": "#0000001f",
        "editor.lineHighlightBackground": "#0000000d",
        "titleBar.activeBackground": paper,
        "titleBar.activeForeground": ink,
        "titleBar.border": rule,
        "editorGroupHeader.tabsBackground": paper,
        "editorGroupHeader.tabsBorder": rule,
        "tab.activeBackground": paper,
        "tab.activeForeground": ink,
        "tab.activeBorderTop": ink,
        "scrollbarSlider.background": rule,
        "focusBorder": ink,
        "terminal.background": paper,
        "terminal.foreground": ink,
    },
    settings: [
        { settings: { foreground: ink, background: paper } },
        {
            scope: ["comment", "punctuation.definition.comment"],
            settings: { foreground: muted, fontStyle: "italic" },
        },
        {
            scope: ["string", "string.quoted", "string.template", "constant.other.symbol"],
            settings: { foreground: ink, fontStyle: "italic" },
        },
        {
            scope: ["punctuation.definition.string"],
            settings: { foreground: muted },
        },
        {
            scope: ["keyword.control", "keyword.other", "storage", "storage.type", "storage.modifier"],
            settings: { foreground: ink, fontStyle: "bold" },
        },
        {
            scope: [
                "entity.name.function",
                "support.function",
                "variable.function",
                "meta.function-call",
                "entity.name.function.member",
            ],
            settings: { foreground: ink, fontStyle: "underline" },
        },
        {
            scope: [
                "punctuation",
                "keyword.operator",
                "meta.brace",
                "punctuation.separator",
                "punctuation.terminator",
            ],
            settings: { foreground: muted },
        },
        {
            scope: ["constant.numeric", "constant.language", "constant.other"],
            settings: { foreground: ink },
        },
        {
            scope: ["entity.name.type", "entity.name.class", "support.type", "support.class"],
            settings: { foreground: ink },
        },
    ],
};
