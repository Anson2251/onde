"use strict";

// Declarative VNode builder (`h`), reconciler (`mount`), and Elm-style MVU (`app`)
// built on top of @onde/gui-iup's typed widget layer and single C shim dispatcher.

const { symbols } = require("./binding");
const { Expand } = require("./enums");
const { state, handleKey, open, run, quit, setDispatch } = require("./events");
const widgets = require("./widgets");
const { canvas } = require("./canvas");
const { surface } = require("./surface");
const { htmlview, HTMLVIEW_DEFAULT_STYLE } = require("./htmlview");
const { isReactiveStyle } = require("./css");

const {
    Element,
    TYPED_PROPS,
    unwrapElement,
    applyAutoMinSize,
    resolveTypedAttr,
    setAttribute,
    setTypedProperty,
    setListItems,
    setTableHeaders,
    setTableRows,
} = widgets;

const VNODE = Symbol("onde.gui.vnode");

const SKIP_PATCH_PROPS = new Set(["key", "ref", "children", "child"]);

// IUP containers that prepend an internal child (e.g. bar/handle) at index 0 before user children.
const INTERNAL_CHILD_OFFSET = {
    expander: 1,
    sbox: 1,
    detachBox: 1,
    split: 1,
};

// --- Child flattening & VNode creation ---------------------------------------------------------

function flattenChildren(input, out = []) {
    if (input === null || input === undefined || typeof input === "boolean") {
        return out;
    }
    if (Array.isArray(input)) {
        for (const item of input) flattenChildren(item, out);
        return out;
    }
    out.push(input);
    return out;
}

function isVNode(value) {
    return (
        typeof value === "object" &&
        value !== null &&
        (Boolean(value[VNODE]) ||
            typeof value.type === "string" ||
            typeof value.type === "function")
    );
}

function isExternalMount(value) {
    return (
        value instanceof Element ||
        (typeof value === "object" && value !== null && value.element instanceof Element)
    );
}

function h(type, props, ...rest) {
    if (typeof type !== "string" && typeof type !== "function") {
        throw new TypeError(
            `h(type, ...) requires a widget name or component function, got ${typeof type}`,
        );
    }
    let normProps = props;
    let rawChildren = rest;

    // Allow h("vbox", [child1, child2]) without an empty props object.
    if (Array.isArray(props) || isVNode(props) || isExternalMount(props)) {
        rawChildren = [props, ...rest];
        normProps = null;
    }

    const p = normProps ? { ...normProps } : {};
    const key = p.key !== undefined ? p.key : undefined;
    if ("key" in p) delete p.key;

    let children;
    if (rawChildren.length > 0) {
        children = flattenChildren(rawChildren);
    } else if (p.children !== undefined) {
        children = flattenChildren(p.children);
        delete p.children;
    } else if (p.child !== undefined) {
        children = flattenChildren(p.child);
        delete p.child;
    } else {
        children = [];
    }

    // For text-first widgets like h("button", { onClick }, "Save"), fold a single string child into text.
    if (
        typeof type === "string" &&
        (type === "label" ||
            type === "button" ||
            type === "toggle" ||
            type === "item" ||
            type === "surface") &&
        children.length === 1 &&
        typeof children[0] === "string"
    ) {
        if (p.text === undefined && p.title === undefined) {
            p.text = children[0];
        }
        children = [];
    }

    return {
        [VNODE]: true,
        type,
        key,
        props: p,
        children,
    };
}

// Convenience shorthands: h.dialog(...), h.vbox(...), h.button(...), etc.
function textFirst(type) {
    return (textOrProps, props) => {
        if (
            typeof textOrProps === "object" &&
            textOrProps !== null &&
            !Array.isArray(textOrProps)
        ) {
            return h(type, textOrProps);
        }
        return h(type, {
            ...props,
            text: textOrProps === undefined ? "" : String(textOrProps),
        });
    };
}

function containerShorthand(type) {
    return (propsOrChildren, children) => {
        if (
            Array.isArray(propsOrChildren) ||
            isVNode(propsOrChildren) ||
            isExternalMount(propsOrChildren)
        ) {
            return h(type, null, propsOrChildren);
        }
        return h(type, propsOrChildren || null, children);
    };
}

function leafShorthand(type) {
    return (props) => h(type, props || null);
}

function singleChildShorthand(type) {
    return (propsOrChild, childOrProps) => {
        if (isVNode(propsOrChild) || isExternalMount(propsOrChild)) {
            return h(type, childOrProps || null, propsOrChild);
        }
        return h(type, propsOrChild || null, childOrProps);
    };
}

h.dialog = containerShorthand("dialog");
h.vbox = containerShorthand("vbox");
h.hbox = containerShorthand("hbox");
h.grid = containerShorthand("grid");
h.zbox = containerShorthand("zbox");
h.multiBox = containerShorthand("multiBox");
h.cbox = containerShorthand("cbox");
h.tabs = containerShorthand("tabs");
h.menu = (children) => h("menu", null, children);
h.radio = singleChildShorthand("radio");
h.frame = singleChildShorthand("frame");
h.scroll = singleChildShorthand("scroll");
h.expander = singleChildShorthand("expander");
h.sbox = singleChildShorthand("sbox");
h.backgroundBox = singleChildShorthand("backgroundBox");
h.detachBox = singleChildShorthand("detachBox");
h.popover = singleChildShorthand("popover");
h.split = (propsOrChildren, child1, child2) => {
    if (Array.isArray(propsOrChildren)) {
        return h("split", child1 || null, propsOrChildren);
    }
    return h("split", propsOrChildren || null, child1, child2);
};
h.submenu = (title, child, props) => h("submenu", { ...props, title: String(title) }, child);

h.label = textFirst("label");
h.button = textFirst("button");
h.toggle = textFirst("toggle");
h.item = textFirst("item");
h.link = (urlOrProps, titleOrProps, props) => {
    if (typeof urlOrProps === "object" && urlOrProps !== null && !Array.isArray(urlOrProps)) {
        return h("link", urlOrProps);
    }
    if (typeof titleOrProps === "object" && titleOrProps !== null && !Array.isArray(titleOrProps)) {
        return h("link", { ...titleOrProps, url: String(urlOrProps) });
    }
    return h("link", {
        ...props,
        url: urlOrProps === undefined ? "" : String(urlOrProps),
        title: titleOrProps === undefined ? undefined : String(titleOrProps),
    });
};

h.text = leafShorthand("text");
h.list = leafShorthand("list");
h.progress = leafShorthand("progress");
h.slider = leafShorthand("slider");
h.datePick = leafShorthand("datePick");
h.calendar = leafShorthand("calendar");
h.tree = leafShorthand("tree");
h.table = leafShorthand("table");
h.dial = leafShorthand("dial");
h.colorBar = leafShorthand("colorBar");
h.colorBrowser = leafShorthand("colorBrowser");
h.canvas = leafShorthand("canvas");
h.surface = textFirst("surface");
h.htmlview = (htmlOrProps, props) => {
    if (typeof htmlOrProps === "string") {
        return h("htmlview", { ...props, html: htmlOrProps });
    }
    if (htmlOrProps && typeof htmlOrProps === "object") {
        return h("htmlview", htmlOrProps);
    }
    return h("htmlview", props || null);
};
h.separator = () => h("separator", null);
h.menuSeparator = () => h("menuSeparator", null);
h.fill = () => h("fill", null);
h.space = leafShorthand("space");

// --- Native IUP child manipulation helpers -----------------------------------------------------

function insertChildAt(parentHandle, childHandle, index) {
    const ref = symbols.IupGetChild(parentHandle, index);
    if (ref === null) {
        symbols.IupAppend(parentHandle, childHandle);
    } else {
        symbols.IupInsert(parentHandle, ref, childHandle);
    }
    const dlg = symbols.IupGetDialog(parentHandle);
    if (dlg !== null) {
        symbols.IupMap(childHandle);
    }
}

function refreshContainer(parentHandle) {
    const dlg = symbols.IupGetDialog(parentHandle);
    symbols.IupRefresh(dlg !== null ? dlg : parentHandle);
    if (dlg !== null) {
        const dlgEl = state.byHandle.get(handleKey(dlg));
        if (dlgEl) applyAutoMinSize(dlgEl);
    }
}

// --- Node resolution, mounting, patching & teardown --------------------------------------------

function resolveNode(raw) {
    if (isExternalMount(raw)) return raw;
    if (!isVNode(raw)) {
        throw new TypeError(`Expected a VNode or GUI element, got ${typeof raw}`);
    }
    let current = raw;
    let depth = 0;
    while (typeof current.type === "function") {
        depth += 1;
        if (depth > 64) {
            throw new Error("Exceeded max component nesting depth (64)");
        }
        const compProps = { ...current.props, children: current.children };
        const rendered = current.type(compProps, current.children);
        if (!isVNode(rendered) && !isExternalMount(rendered)) {
            throw new TypeError(
                `Component "${current.type.name || "anonymous"}" must return a VNode`,
            );
        }
        if (current.key !== undefined && isVNode(rendered) && rendered.key === undefined) {
            current = { ...rendered, key: current.key };
        } else {
            current = rendered;
        }
    }
    return current;
}

function applyRef(ref, value) {
    if (!ref) return;
    if (typeof ref === "function") {
        ref(value);
    } else if (typeof ref === "object") {
        ref.current = value;
    }
}

function styleValueEqual(a, b) {
    if (Object.is(a, b)) return true;
    if (!a || !b || typeof a !== typeof b) return false;
    if (isReactiveStyle(a) || isReactiveStyle(b)) return a === b;
    if (Array.isArray(a) || Array.isArray(b)) {
        if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
        for (let i = 0; i < a.length; i++) {
            if (!styleValueEqual(a[i], b[i])) return false;
        }
        return true;
    }
    if (typeof a === "object") {
        const ka = Object.keys(a);
        const kb = Object.keys(b);
        if (ka.length !== kb.length) return false;
        for (const k of ka) {
            if (!Object.prototype.hasOwnProperty.call(b, k)) return false;
            if (!styleValueEqual(a[k], b[k])) return false;
        }
        return true;
    }
    return false;
}

const SURFACE_CUSTOM_DEFAULTS = Object.freeze({
    name: "",
    text: "",
    icon: null,
    style: null,
    className: "",
    styleSheet: null,
    checkable: false,
    checked: false,
    disabled: false,
    canFocus: true,
    scrollbar: "none",
    scrollAutoHide: true,
    scrollMin: null,
    scrollMax: null,
    scrollPage: null,
    scrollPosition: null,
    scrollLineStep: null,
    size: null,
    rastersize: null,
    onClick: null,
    onChange: null,
    onPaint: null,
    onPointerDown: null,
    onPointerUp: null,
    onPointerMove: null,
    onPointerEnter: null,
    onPointerLeave: null,
    onWheel: null,
    onFocus: null,
    onBlur: null,
    onMap: null,
    onKey: null,
});

const HTMLVIEW_CUSTOM_DEFAULTS = Object.freeze({
    ...SURFACE_CUSTOM_DEFAULTS,
    html: "",
    baseUrl: "",
    resetKey: undefined,
    style: HTMLVIEW_DEFAULT_STYLE,
    onLink: null,
    onSelectionChange: null,
    onCopy: null,
    contextMenu: true,
});

const CANVAS_CUSTOM_PROPS = new Set([
    "onDraw",
    "onPointerDown",
    "onPointerUp",
    "onButton",
    "canFocus",
    "cursor",
    "transparent",
]);

function shallowArrayEqual(a, b) {
    if (a === b) return true;
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
        if (!Object.is(a[i], b[i])) return false;
    }
    return true;
}

function createWidgetFromVNode(node, childEls, menuEl) {
    const props = node.props || {};
    const opts = menuEl ? { ...props, menu: menuEl } : props;
    const textVal = props.text !== undefined ? props.text : props.title;

    switch (node.type) {
        case "dialog":
            return widgets.dialog({
                ...opts,
                children: childEls.length === 1 ? childEls[0] : childEls,
            });
        case "vbox":
            return widgets.vbox(childEls, opts);
        case "hbox":
            return widgets.hbox(childEls, opts);
        case "grid":
            return widgets.grid(childEls, opts);
        case "zbox":
            return widgets.zbox(childEls, opts);
        case "multiBox":
            return widgets.multiBox(childEls, opts);
        case "cbox":
            return widgets.cbox(childEls, opts);
        case "tabs":
            return widgets.tabs(childEls, opts);
        case "menu":
            return widgets.menu(childEls);
        case "radio":
            return widgets.radio(childEls[0] || null, opts);
        case "frame":
            return widgets.frame(childEls[0] || null, opts);
        case "scroll":
            return widgets.scroll(childEls[0] || null, opts);
        case "expander":
            return widgets.expander(childEls[0] || null, opts);
        case "sbox":
            return widgets.sbox(childEls[0] || null, opts);
        case "backgroundBox":
            return widgets.backgroundBox(childEls[0] || null, opts);
        case "detachBox":
            return widgets.detachBox(childEls[0] || null, opts);
        case "popover":
            return widgets.popover(childEls[0] || null, opts);
        case "split":
            return widgets.split(childEls[0] || null, childEls[1] || null, opts);
        case "submenu":
            return widgets.submenu(props.title || "", childEls[0] || null);
        case "fill":
            return widgets.fill();
        case "space":
            return widgets.space(opts);
        case "label":
            return widgets.label(textVal, opts);
        case "button":
            return widgets.button(textVal, opts);
        case "text":
            return widgets.text(opts);
        case "toggle":
            return widgets.toggle(textVal, opts);
        case "list":
            return widgets.list(opts);
        case "progress":
            return widgets.progress(opts);
        case "slider":
            return widgets.slider(opts);
        case "link":
            return widgets.link(props.url || "", textVal, opts);
        case "datePick":
            return widgets.datePick(opts);
        case "calendar":
            return widgets.calendar(opts);
        case "tree":
            return widgets.tree(opts);
        case "table":
            return widgets.table(opts);
        case "dial":
            return widgets.dial(opts);
        case "colorBar":
            return widgets.colorBar(opts);
        case "colorBrowser":
            return widgets.colorBrowser(opts);
        case "canvas":
            return canvas(opts);
        case "surface":
            return surface({ ...opts, _mvu: true });
        case "htmlview":
            return htmlview(opts);
        case "separator":
            return widgets.separator();
        case "item":
            return widgets.item(textVal || "", opts);
        case "menuSeparator":
            return widgets.menuSeparator();
        default:
            throw new TypeError(`Unknown declarative widget type "${node.type}"`);
    }
}

function mountNode(rawNode) {
    open();
    const node = resolveNode(rawNode);

    if (isExternalMount(node)) {
        return {
            node,
            el: unwrapElement(node, "mounted child"),
            children: [],
            menuInst: null,
            external: true,
        };
    }

    const props = node.props || {};
    const children = [];
    for (const childRaw of node.children || []) {
        children.push(mountNode(childRaw));
    }

    let menuInst = null;
    let menuEl = null;
    if (node.type === "dialog" && props.menu !== undefined && props.menu !== null) {
        if (isVNode(props.menu)) {
            menuInst = mountNode(props.menu);
            menuEl = menuInst.el;
        } else {
            menuEl = unwrapElement(props.menu, "dialog menu");
        }
    }

    // Always wrap declarative dialog children in a managed internal vbox so IupDialog
    // maintains its single-child invariant across 0 <-> 1 <-> N child transitions.
    let dialogWrapperEl = null;
    let el;
    if (node.type === "dialog") {
        dialogWrapperEl = widgets.vbox(children.map((c) => c.el));
        el = createWidgetFromVNode(node, [dialogWrapperEl], menuEl);
    } else {
        el = createWidgetFromVNode(
            node,
            children.map((c) => c.el),
            menuEl,
        );
    }

    applyRef(props.ref, el);

    return {
        node,
        el,
        containerEl: dialogWrapperEl || el,
        children,
        menuInst,
        external: false,
    };
}

function destroyInst(inst) {
    if (!inst) return;
    if (inst.external) return;

    applyRef(inst.node && inst.node.props && inst.node.props.ref, null);
    for (const child of inst.children) {
        if (child.external) {
            symbols.IupDetach(child.el.handle);
        } else {
            destroyInst(child);
        }
    }
    inst.children = [];

    if (inst.menuInst) {
        if (inst.el && !inst.el.destroyed && inst.el.kind === "dialog") {
            symbols.IupSetAttributeHandle(inst.el.handle, "MENU", null);
        }
        destroyInst(inst.menuInst);
        inst.menuInst = null;
    }

    if (!inst.el.destroyed) {
        inst.el.destroy();
    }
}

function patchProps(inst, prevProps, nextProps) {
    const el = inst.el;
    const customDefaults =
        el.kind === "surface"
            ? SURFACE_CUSTOM_DEFAULTS
            : el.kind === "htmlview"
              ? HTMLVIEW_CUSTOM_DEFAULTS
              : null;

    // Handle ref change.
    if (prevProps.ref !== nextProps.ref) {
        applyRef(prevProps.ref, null);
        applyRef(nextProps.ref, el);
    }

    // Remove props that were present before and dropped now.
    for (const key of Object.keys(prevProps)) {
        if (SKIP_PATCH_PROPS.has(key) || key in nextProps) continue;
        if (key === "menu" && el.kind === "dialog") {
            setTypedProperty(el, "menu", null);
            if (inst.menuInst) {
                destroyInst(inst.menuInst);
                inst.menuInst = null;
            }
            continue;
        }
        if (customDefaults && Object.prototype.hasOwnProperty.call(customDefaults, key)) {
            el[key] = customDefaults[key];
            continue;
        }
        if (el.kind === "canvas" && CANVAS_CUSTOM_PROPS.has(key)) {
            el[key] =
                key === "canFocus" || key === "transparent"
                    ? false
                    : key === "cursor"
                      ? "default"
                      : null;
            continue;
        }
        if (/^on[A-Z]/.test(key)) {
            el.off(key);
            continue;
        }
        if (key === "items" && el.kind === "list") {
            setListItems(el, []);
            continue;
        }
        if (key === "headers" && el.kind === "table") {
            setTableHeaders(el, []);
            continue;
        }
        if (key === "rows" && el.kind === "table") {
            setTableRows(el, []);
            continue;
        }
        if (key === "anchor" && el.kind === "popover") {
            setTypedProperty(el, "anchor", null);
            continue;
        }
        const spec = TYPED_PROPS[key];
        if (spec) {
            if (key === "expand" && el.kind === "button") {
                setAttribute(el, "EXPAND", Expand.No);
            } else {
                const attr = resolveTypedAttr(el, key, spec);
                setAttribute(el, attr, null);
                if (
                    (key === "minSize" || key === "maxSize" || key === "shrink") &&
                    el.kind === "dialog"
                ) {
                    applyAutoMinSize(el);
                }
            }
        }
    }

    // Apply added or changed props.
    for (const key of Object.keys(nextProps)) {
        if (SKIP_PATCH_PROPS.has(key)) continue;
        const prevVal = prevProps[key];
        const nextVal = nextProps[key];

        if (key === "menu" && el.kind === "dialog") {
            if (isVNode(nextVal)) {
                if (inst.menuInst) {
                    inst.menuInst = patchNode(inst.menuInst, nextVal);
                } else {
                    inst.menuInst = mountNode(nextVal);
                    setTypedProperty(el, "menu", inst.menuInst.el);
                }
            } else if (!Object.is(prevVal, nextVal)) {
                if (inst.menuInst) {
                    destroyInst(inst.menuInst);
                    inst.menuInst = null;
                }
                setTypedProperty(el, "menu", nextVal);
            }
            continue;
        }

        if (key === "items" && el.kind === "list") {
            if (!shallowArrayEqual(prevVal, nextVal)) {
                setListItems(el, nextVal);
            }
            continue;
        }
        if (key === "headers" && el.kind === "table") {
            if (!shallowArrayEqual(prevVal, nextVal)) {
                setTableHeaders(el, nextVal);
            }
            continue;
        }
        if (key === "rows" && el.kind === "table") {
            if (!Object.is(prevVal, nextVal)) {
                setTableRows(el, nextVal);
            }
            continue;
        }

        if (customDefaults && Object.prototype.hasOwnProperty.call(customDefaults, key)) {
            if (key === "style" || key === "icon") {
                if (!styleValueEqual(prevVal, nextVal)) {
                    el[key] = nextVal;
                }
            } else if (!Object.is(prevVal, nextVal)) {
                el[key] = nextVal;
            }
            continue;
        }
        if (el.kind === "canvas" && CANVAS_CUSTOM_PROPS.has(key)) {
            if (!Object.is(prevVal, nextVal)) {
                el[key] = nextVal;
            }
            continue;
        }

        if (Object.is(prevVal, nextVal)) continue;
        setTypedProperty(el, key, nextVal);
    }
}

function sameNodeKind(prevInst, nextNode) {
    if (isExternalMount(nextNode)) {
        return prevInst.external && prevInst.el === unwrapElement(nextNode, "child");
    }
    return !prevInst.external && prevInst.node.type === nextNode.type;
}

function patchChildren(parentInst, rawNextChildren) {
    const containerEl = parentInst.containerEl || parentInst.el;
    const parentHandle = containerEl.handle;
    const prevChildren = parentInst.children;
    const nextNodes = (rawNextChildren || []).map(resolveNode);

    const prevKeyed = new Map();
    const prevUnkeyed = [];
    for (let i = 0; i < prevChildren.length; i++) {
        const inst = prevChildren[i];
        const k = !inst.external && inst.node ? inst.node.key : undefined;
        if (k !== undefined) {
            prevKeyed.set(k, inst);
        } else {
            prevUnkeyed.push({ index: i, inst, used: false });
        }
    }

    const usedPrev = new Set();
    const nextInsts = [];
    let unkeyedCursor = 0;
    let structureChanged = false;

    for (let i = 0; i < nextNodes.length; i++) {
        const nextNode = nextNodes[i];
        const nextKey = !isExternalMount(nextNode) ? nextNode.key : undefined;
        let matched = null;

        if (nextKey !== undefined) {
            const candidate = prevKeyed.get(nextKey);
            if (candidate && sameNodeKind(candidate, nextNode)) {
                matched = candidate;
                usedPrev.add(candidate);
            }
        } else {
            // Try positional match first, then next unused unkeyed slot of the same kind.
            const positional = prevChildren[i];
            if (
                positional &&
                !usedPrev.has(positional) &&
                (positional.external || positional.node.key === undefined) &&
                sameNodeKind(positional, nextNode)
            ) {
                matched = positional;
                usedPrev.add(positional);
            } else {
                while (unkeyedCursor < prevUnkeyed.length) {
                    const entry = prevUnkeyed[unkeyedCursor++];
                    if (!usedPrev.has(entry.inst) && sameNodeKind(entry.inst, nextNode)) {
                        matched = entry.inst;
                        usedPrev.add(entry.inst);
                        break;
                    }
                }
            }
        }

        if (matched) {
            const patched = patchNode(matched, nextNode);
            nextInsts.push({ inst: patched, isNew: patched !== matched });
            if (patched !== matched) structureChanged = true;
        } else {
            nextInsts.push({ inst: mountNode(nextNode), isNew: true });
            structureChanged = true;
        }
    }

    // Detach and destroy removed children.
    for (const oldInst of prevChildren) {
        if (usedPrev.has(oldInst)) continue;
        structureChanged = true;
        symbols.IupDetach(oldInst.el.handle);
        if (!oldInst.external) {
            destroyInst(oldInst);
        }
    }

    // Synchronize order and insert new children into the native container.
    const childOffset = INTERNAL_CHILD_OFFSET[containerEl.kind] || 0;
    for (let i = 0; i < nextInsts.length; i++) {
        const { inst, isNew } = nextInsts[i];
        const childHandle = inst.el.handle;
        const nativeIndex = i + childOffset;
        if (isNew) {
            insertChildAt(parentHandle, childHandle, nativeIndex);
            structureChanged = true;
        } else {
            // If IUP reparented a detachBox into a floating window, keep patching it in place
            // without yanking it back into the original parent container.
            if (inst.el.kind === "detachBox") {
                const curParent = symbols.IupGetParent(childHandle);
                if (curParent !== null && curParent.address !== parentHandle.address) {
                    continue;
                }
            }
            const currentAtPos = symbols.IupGetChild(parentHandle, nativeIndex);
            if (currentAtPos === null || currentAtPos.address !== childHandle.address) {
                symbols.IupDetach(childHandle);
                insertChildAt(parentHandle, childHandle, nativeIndex);
                structureChanged = true;
            }
        }
    }

    parentInst.children = nextInsts.map((entry) => entry.inst);
    if (structureChanged) {
        refreshContainer(parentHandle);
    }
}

function patchNode(prevInst, rawNext) {
    const nextNode = resolveNode(rawNext);
    if (!sameNodeKind(prevInst, nextNode)) {
        return mountNode(nextNode);
    }
    if (prevInst.external) {
        return prevInst;
    }

    const prevProps = prevInst.node.props || {};
    const nextProps = nextNode.props || {};
    patchProps(prevInst, prevProps, nextProps);
    patchChildren(prevInst, nextNode.children);
    prevInst.node = nextNode;
    if (prevInst.el.kind === "dialog") {
        // Recompute layout so updated labels/buttons update NATURALSIZE before clamping MINSIZE.
        refreshContainer(prevInst.el.handle);
    }
    return prevInst;
}

// --- Public mount() and app() (MVU) ------------------------------------------------------------

function mount(vnode) {
    let inst = mountNode(vnode);
    let destroyed = false;

    return {
        get root() {
            return inst ? inst.el : null;
        },
        update(nextVNode) {
            if (destroyed) {
                throw new Error("Cannot update a destroyed mount");
            }
            const next = patchNode(inst, nextVNode);
            if (next !== inst) {
                destroyInst(inst);
                inst = next;
            }
            return inst.el;
        },
        destroy() {
            if (destroyed) return;
            destroyed = true;
            destroyInst(inst);
            inst = null;
        },
    };
}

function app(spec) {
    if (!spec || typeof spec !== "object") {
        throw new TypeError("gui.app(spec) requires a spec object");
    }
    if (typeof spec.view !== "function") {
        throw new TypeError("gui.app(spec) requires a view(model, ctx) function");
    }

    let model = typeof spec.init === "function" ? spec.init() : spec.init;
    let renderScheduled = false;
    let stopped = false;

    const ctx = {
        send,
        quit(code = 0) {
            stopped = true;
            quit(code);
        },
    };

    const mounted = mount(spec.view(model, ctx));

    function flushRender() {
        renderScheduled = false;
        if (stopped) return;
        mounted.update(spec.view(model, ctx));
    }

    function scheduleRender() {
        if (renderScheduled || stopped) return;
        renderScheduled = true;
        queueMicrotask(flushRender);
    }

    function send(msg, ev) {
        if (stopped) return;
        if (typeof spec.update === "function") {
            const next = spec.update(model, msg, ev || null, ctx);
            if (next !== undefined && !Object.is(next, model)) {
                model = next;
                scheduleRender();
            }
        }
    }

    setDispatch((msg, ev) => {
        if (ev && ev.callback === "CLOSE_CB" && typeof spec.onClose === "function") {
            return spec.onClose(model, ev, ctx);
        }
        send(msg, ev);
    });

    if (spec.show !== false && mounted.root && mounted.root.kind === "dialog") {
        mounted.root.show();
    }

    const done = run({
        quitOnLastWindow: spec.quitOnLastWindow,
        handleSignals: spec.handleSignals,
    }).then((code) => {
        stopped = true;
        return code;
    });

    return {
        send,
        getModel: () => model,
        mount: mounted,
        quit: ctx.quit,
        done,
    };
}

module.exports = {
    VNODE,
    h,
    mount,
    app,
    isVNode,
    isExternalMount,
    mountNode,
    patchNode,
    destroyInst,
    insertChildAt,
    refreshContainer,
};
