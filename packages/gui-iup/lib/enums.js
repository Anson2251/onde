"use strict";

// Validated string-literal attribute enums and branded integer message enums.
//
// Attribute enums use canonical lowercase JS strings (`"horizontal"`, `"center"`, ...)
// mapped bidirectionally to IUP's uppercase strings (`"HORIZONTAL"`, `"ACENTER"`, ...),
// so callers can write `el.expand = "horizontal"` OR `el.expand = gui.Expand.Horizontal`
// with identical runtime TypeError validation and natural `===` equality.

const ENUM = Symbol("onde.gui.enum");

// Branded enum factory for Elm-style integer Msg tags (`gui.enum("Msg", { Inc: 1, ... })`).
function makeEnum(name, variants) {
    if (typeof name !== "string" || name.length === 0) {
        throw new TypeError("gui.enum(name, variants) requires a non-empty enum name");
    }
    if (!variants || typeof variants !== "object") {
        throw new TypeError("gui.enum(name, variants) requires a variants object");
    }
    const out = {};
    for (const [key, value] of Object.entries(variants)) {
        out[key] = Object.freeze({
            [ENUM]: name,
            name: key,
            value,
            toString() {
                return String(value);
            },
            [Symbol.toPrimitive]() {
                return value;
            },
        });
    }
    Object.defineProperty(out, "name", { value: name });
    return Object.freeze(out);
}

function makeStringEnum(name, entries) {
    const publicEnum = {};
    const toIup = new Map();
    const fromIup = new Map();
    const allowedList = [];

    for (const [key, jsValue, iupValue] of entries) {
        publicEnum[key] = jsValue;
        toIup.set(jsValue, iupValue);
        fromIup.set(iupValue, jsValue);
        allowedList.push(`"${jsValue}"`);
    }

    return {
        name,
        values: Object.freeze(publicEnum),
        toIup,
        fromIup,
        describe: allowedList.join(" | "),
    };
}

const ALIGN_SPEC = makeStringEnum("Align", [
    ["Left", "left", "ALEFT"],
    ["Center", "center", "ACENTER"],
    ["Right", "right", "ARIGHT"],
    ["Top", "top", "ATOP"],
    ["Bottom", "bottom", "ABOTTOM"],
]);

const EXPAND_SPEC = makeStringEnum("Expand", [
    ["No", "no", "NO"],
    ["Yes", "yes", "YES"],
    ["Horizontal", "horizontal", "HORIZONTAL"],
    ["Vertical", "vertical", "VERTICAL"],
    ["HorizontalFree", "horizontalFree", "HORIZONTALFREE"],
    ["VerticalFree", "verticalFree", "VERTICALFREE"],
]);

const RESIZE_SPEC = makeStringEnum("Resize", [
    ["No", "no", "NO"],
    ["Yes", "yes", "YES"],
]);

const ORIENTATION_SPEC = makeStringEnum("Orientation", [
    ["Horizontal", "horizontal", "HORIZONTAL"],
    ["Vertical", "vertical", "VERTICAL"],
]);

const DIAL_ORIENTATION_SPEC = makeStringEnum("DialOrientation", [
    ["Horizontal", "horizontal", "HORIZONTAL"],
    ["Vertical", "vertical", "VERTICAL"],
    ["Circular", "circular", "CIRCULAR"],
]);

const EXPANDER_STATE_SPEC = makeStringEnum("ExpanderState", [
    ["Open", "open", "OPEN"],
    ["Close", "close", "CLOSE"],
]);

const BAR_POSITION_SPEC = makeStringEnum("BarPosition", [
    ["Top", "top", "TOP"],
    ["Bottom", "bottom", "BOTTOM"],
    ["Left", "left", "LEFT"],
    ["Right", "right", "RIGHT"],
]);

const DIRECTION_SPEC = makeStringEnum("Direction", [
    ["North", "north", "NORTH"],
    ["South", "south", "SOUTH"],
    ["East", "east", "EAST"],
    ["West", "west", "WEST"],
]);

const SELECTION_MODE_SPEC = makeStringEnum("SelectionMode", [
    ["None", "none", "NONE"],
    ["Single", "single", "SINGLE"],
    ["Multiple", "multiple", "MULTIPLE"],
]);

const PLACEMENT_SPEC = makeStringEnum("Placement", [
    ["Top", "top", "TOP"],
    ["Bottom", "bottom", "BOTTOM"],
    ["Left", "left", "LEFT"],
    ["Right", "right", "RIGHT"],
]);

const DIALOG_TYPE_SPEC = makeStringEnum("DialogType", [
    ["Open", "open", "OPEN"],
    ["Save", "save", "SAVE"],
    ["Dir", "dir", "DIR"],
]);

const MESSAGE_TYPE_SPEC = makeStringEnum("MessageType", [
    ["Information", "info", "INFORMATION"],
    ["Error", "error", "ERROR"],
    ["Warning", "warning", "WARNING"],
    ["Question", "question", "QUESTION"],
]);

const MESSAGE_BUTTONS_SPEC = makeStringEnum("MessageButtons", [
    ["Ok", "ok", "OK"],
    ["OkCancel", "okCancel", "OKCANCEL"],
    ["RetryCancel", "retryCancel", "RETRYCANCEL"],
    ["YesNo", "yesNo", "YESNO"],
    ["YesNoCancel", "yesNoCancel", "YESNOCANCEL"],
]);

const ATTR_SPECS = {
    ALIGNMENT: [ALIGN_SPEC],
    EXPAND: [EXPAND_SPEC],
    RESIZE: [RESIZE_SPEC],
    ORIENTATION: [ORIENTATION_SPEC],
    DIALOGTYPE: [DIALOG_TYPE_SPEC, MESSAGE_TYPE_SPEC],
    BUTTONS: [MESSAGE_BUTTONS_SPEC],
    BARPOSITION: [BAR_POSITION_SPEC],
    DIRECTION: [DIRECTION_SPEC],
    SELECTIONMODE: [SELECTION_MODE_SPEC],
    PLACEMENT: [PLACEMENT_SPEC],
};

function specsFor(attr, widgetKind) {
    if (attr === "DIALOGTYPE") {
        if (widgetKind === "fileDialog") return [DIALOG_TYPE_SPEC];
        if (widgetKind === "messageDialog") return [MESSAGE_TYPE_SPEC];
    }
    if (attr === "ORIENTATION" && widgetKind === "dial") {
        return [DIAL_ORIENTATION_SPEC];
    }
    if (attr === "STATE" && widgetKind === "expander") {
        return [EXPANDER_STATE_SPEC];
    }
    return ATTR_SPECS[attr] || null;
}

function isEnumVariant(value) {
    return typeof value === "object" && value !== null && Boolean(value[ENUM]);
}

function isMessage(value) {
    return isEnumVariant(value) && Number.isInteger(value.value) && value.value > 0;
}

function encodeAttribute(name, value, widgetKind) {
    const specs = specsFor(name, widgetKind);
    if (specs) {
        if (typeof value === "string") {
            for (const spec of specs) {
                const iup = spec.toIup.get(value);
                if (iup !== undefined) return iup;
            }
        }
        const expected = specs.map((s) => s.describe).join(" | ");
        throw new TypeError(`${name} expects ${expected}, got ${JSON.stringify(value)}`);
    }
    if (isEnumVariant(value)) {
        return String(value.value);
    }
    if (typeof value === "boolean") return value ? "YES" : "NO";
    return String(value);
}

function decodeAttribute(name, raw, widgetKind) {
    const specs = specsFor(name, widgetKind);
    if (!specs || typeof raw !== "string") return raw;
    for (const spec of specs) {
        const jsVal = spec.fromIup.get(raw);
        if (jsVal !== undefined) return jsVal;
    }
    return raw;
}

module.exports = {
    ENUM,
    makeEnum,
    isEnumVariant,
    isMessage,
    encodeAttribute,
    decodeAttribute,
    Align: ALIGN_SPEC.values,
    Expand: EXPAND_SPEC.values,
    Resize: RESIZE_SPEC.values,
    Orientation: ORIENTATION_SPEC.values,
    DialOrientation: DIAL_ORIENTATION_SPEC.values,
    ExpanderState: EXPANDER_STATE_SPEC.values,
    BarPosition: BAR_POSITION_SPEC.values,
    Direction: DIRECTION_SPEC.values,
    SelectionMode: SELECTION_MODE_SPEC.values,
    Placement: PLACEMENT_SPEC.values,
    DialogType: DIALOG_TYPE_SPEC.values,
    MessageType: MESSAGE_TYPE_SPEC.values,
    MessageButtons: MESSAGE_BUTTONS_SPEC.values,
};
