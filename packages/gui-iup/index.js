"use strict";

// @onde/gui-iup — Native desktop GUI plugin for onde (ADR-0017).

const { constants, libPath, symbols } = require("./lib/binding");
const {
    makeEnum,
    Align,
    Expand,
    Resize,
    Orientation,
    DialOrientation,
    ExpanderState,
    BarPosition,
    Direction,
    SelectionMode,
    Placement,
    DialogType,
    MessageType,
    MessageButtons,
} = require("./lib/enums");
const { open, close, run, quit, setDispatch } = require("./lib/events");
const widgets = require("./lib/widgets");
const { canvas } = require("./lib/canvas");
const { surface } = require("./lib/surface");
const { htmlview } = require("./lib/htmlview");
const { styleSheet, reactiveStyle } = require("./lib/css");
const { theme } = require("./lib/theme");
const { h, mount, app } = require("./lib/declarative");
const { factory } = require("./lib/factory");

function version() {
    return symbols.IupVersion();
}

function devicePixelRatio() {
    const ratio = Number(symbols.iupdrvGetDevicePixelRatio());
    return Number.isFinite(ratio) && ratio > 0 ? ratio : 1;
}

function show(el) {
    open();
    return el.show();
}

function popup(el, x, y) {
    open();
    return el.popup(x, y);
}

const diagnostics = Object.freeze({
    latency: () => JSON.parse(symbols.gui_latency()),
    resetLatency: () => symbols.gui_latency_reset(),
    wakes: () => Number(symbols.gui_wait_count()),
    resetWakes: () => symbols.gui_wait_reset(),
    signalWrites: () => Number(symbols.gui_signal_writes()),
    queueCount: () => symbols.gui_queue_count(),
    libPath,
});

module.exports = {
    // Lifecycle
    open,
    close,
    run,
    quit,
    show,
    popup,
    version,
    devicePixelRatio,

    // Event dispatch & typed enums
    dispatch: setDispatch,
    enum: makeEnum,
    Align,
    Expand,
    Resize,
    Orientation,
    DialOrientation,
    ExpanderState,
    BarPosition,
    Direction,
    SelectionMode,
    Placement,
    DialogType,
    MessageType,
    MessageButtons,
    constants,

    // Attribute helpers
    setAttribute: widgets.setAttribute,
    getAttribute: widgets.getAttribute,
    focus: widgets.focus,

    // Containers & layout
    dialog: widgets.dialog,
    vbox: widgets.vbox,
    hbox: widgets.hbox,
    grid: widgets.grid,
    zbox: widgets.zbox,
    radio: widgets.radio,
    expander: widgets.expander,
    multiBox: widgets.multiBox,
    cbox: widgets.cbox,
    sbox: widgets.sbox,
    backgroundBox: widgets.backgroundBox,
    detachBox: widgets.detachBox,
    popover: widgets.popover,
    frame: widgets.frame,
    scroll: widgets.scroll,
    tabs: widgets.tabs,
    split: widgets.split,
    fill: widgets.fill,
    space: widgets.space,

    // Controls
    label: widgets.label,
    button: widgets.button,
    text: widgets.text,
    toggle: widgets.toggle,
    list: widgets.list,
    progress: widgets.progress,
    slider: widgets.slider,
    separator: widgets.separator,
    link: widgets.link,
    datePick: widgets.datePick,
    calendar: widgets.calendar,
    tree: widgets.tree,
    table: widgets.table,
    dial: widgets.dial,
    colorBar: widgets.colorBar,
    colorBrowser: widgets.colorBrowser,
    canvas,
    surface,
    htmlview,

    // Theme & CSS subset styling (ADR-0018)
    theme,
    styleSheet,
    reactiveStyle,

    // Menus & predefined dialogs
    menu: widgets.menu,
    submenu: widgets.submenu,
    item: widgets.item,
    menuSeparator: widgets.menuSeparator,
    fileDialog: widgets.fileDialog,
    messageDialog: widgets.messageDialog,
    colorDialog: widgets.colorDialog,
    fontDialog: widgets.fontDialog,
    progressDialog: widgets.progressDialog,

    // Non-visual & system utilities
    timer: widgets.timer,
    clipboard: widgets.clipboard,
    tray: widgets.tray,
    notify: widgets.notify,

    // Declarative UI & dynamic collection factory
    h,
    mount,
    app,
    factory,

    // Diagnostics
    diagnostics,
};
