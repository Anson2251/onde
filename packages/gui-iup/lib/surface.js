"use strict";

// Reactive CSS-styled self-drawn leaf widget (`gui.surface`) layered over `gui.canvas` (ADR-0018).

const { symbols } = require("./binding");
const { attachEvent } = require("./events");
const {
    parseRadius,
    parseInlineCss,
    isReactiveStyle,
    subscribeReactiveStyle,
    createOwnedReactiveStyle,
    computeSurfaceStyle,
} = require("./css");
const { theme } = require("./theme");
const { canvas, measureTextOnHandle } = require("./canvas");

const KEY_SPACE = 32;
const KEY_CR = 13;

const SCROLLBAR_VALUES = Object.freeze({
    none: "NO",
    no: "NO",
    false: "NO",
    vertical: "VERTICAL",
    horizontal: "HORIZONTAL",
    both: "YES",
    yes: "YES",
    true: "YES",
});

const SCROLLBAR_ATTRIBUTES = Object.freeze({
    scrollMin: "YMIN",
    scrollMax: "YMAX",
    scrollPage: "DY",
    scrollPosition: "POSY",
    scrollLineStep: "LINEY",
});

function normalizeScrollbar(value) {
    const key =
        value === true ? "true" : value === false ? "false" : String(value).trim().toLowerCase();
    const normalized = SCROLLBAR_VALUES[key];
    if (normalized) return normalized;
    throw new TypeError(`surface scrollbar must be "none", "vertical", "horizontal", or "both"`);
}

function setScrollbarAttribute(handle, attribute, value) {
    if (value === null || value === undefined) {
        symbols.IupStoreAttribute(handle, attribute, null);
        return;
    }
    const number = Number(value);
    if (!Number.isFinite(number)) {
        throw new TypeError(`surface ${attribute.toLowerCase()} must be a finite number`);
    }
    symbols.IupStoreAttribute(handle, attribute, String(number));
}

function normalizeIcon(icon) {
    if (!icon) return null;
    if (typeof icon === "string") {
        return { kind: "svg", svg: icon, viewBox: 24, size: 16, color: null };
    }
    if (typeof icon === "object") {
        if (typeof icon.svg === "string") {
            return {
                kind: "svg",
                svg: icon.svg,
                viewBox: Number(icon.viewBox) || 24,
                size: Number(icon.size) || 16,
                color: icon.color || null,
            };
        }
        if (icon.rgba instanceof Uint8Array) {
            const w = Number(icon.width) || 16;
            const h = Number(icon.height) || 16;
            return {
                kind: "rgba",
                rgba: icon.rgba,
                width: w,
                height: h,
                size: Number(icon.size) || Math.max(w, h),
            };
        }
    }
    return null;
}

function layoutContent(rect, iconSpec, textSize, resolved) {
    const hasIcon = Boolean(iconSpec);
    const hasText = textSize.width > 0 || textSize.height > 0;
    const iconW = hasIcon ? iconSpec.size : 0;
    const iconH = hasIcon ? iconSpec.size : 0;
    const gap = hasIcon && hasText ? resolved.gap : 0;
    const dir = resolved.flexDirection;
    const isColumn = dir === "column" || dir === "column-reverse";
    const isReverse = dir === "row-reverse" || dir === "column-reverse";

    const items = [];
    if (hasIcon) items.push({ kind: "icon", w: iconW, h: iconH });
    if (hasText) items.push({ kind: "text", w: textSize.width, h: textSize.height });
    if (isReverse && items.length === 2) items.reverse();

    const totalMain = isColumn
        ? items.reduce((sum, it) => sum + it.h, 0) + gap
        : items.reduce((sum, it) => sum + it.w, 0) + gap;

    const mainSpace = isColumn ? rect.height : rect.width;
    const crossSpace = isColumn ? rect.width : rect.height;

    let mainStart = 0;
    let betweenGap = gap;
    if (resolved.justifyContent === "flex-end") {
        mainStart = Math.max(0, mainSpace - totalMain);
    } else if (resolved.justifyContent === "center") {
        mainStart = Math.max(0, (mainSpace - totalMain) / 2);
    } else if (resolved.justifyContent === "space-between" && items.length === 2) {
        const itemsOnly = isColumn ? items[0].h + items[1].h : items[0].w + items[1].w;
        betweenGap = Math.max(gap, mainSpace - itemsOnly);
        mainStart = 0;
    }

    const placed = { icon: null, text: null };
    let cursor = mainStart;

    for (let i = 0; i < items.length; i++) {
        const it = items[i];
        const crossSize = isColumn ? it.w : it.h;
        let crossPos = 0;
        if (resolved.alignItems === "flex-end") {
            crossPos = Math.max(0, crossSpace - crossSize);
        } else if (resolved.alignItems === "center") {
            crossPos = Math.max(0, (crossSpace - crossSize) / 2);
        }

        const box = isColumn
            ? { x: rect.x + crossPos, y: rect.y + cursor, w: it.w, h: it.h }
            : { x: rect.x + cursor, y: rect.y + crossPos, w: it.w, h: it.h };

        if (it.kind === "icon") placed.icon = box;
        else placed.text = box;

        cursor += (isColumn ? it.h : it.w) + (i === 0 ? betweenGap : 0);
    }

    // If only text is present, allow textAlign to override horizontal alignment within rect.
    if (!hasIcon && hasText && placed.text) {
        if (resolved.textAlign === "left") placed.text.x = rect.x;
        else if (resolved.textAlign === "right") {
            placed.text.x = rect.x + Math.max(0, rect.width - placed.text.w);
        }
    }

    return placed;
}

function surface(textOrOptions, maybeOptions, widgetKind = "surface") {
    let opts;
    if (typeof textOrOptions === "string") {
        opts = { ...maybeOptions, text: textOrOptions };
    } else {
        opts = { ...textOrOptions };
    }

    // Separate surface-only options from canvas options so applyCommonOptions does not reject them.
    const canvasOpts = {};
    const passThroughKeys = [
        "size",
        "rastersize",
        "minSize",
        "maxSize",
        "expand",
        "visible",
        "tip",
        "tabTitle",
        "cx",
        "cy",
    ];
    for (const k of passThroughKeys) {
        if (opts[k] !== undefined) canvasOpts[k] = opts[k];
    }
    canvasOpts.canFocus = opts.canFocus !== undefined ? Boolean(opts.canFocus) : true;
    canvasOpts.border = false;
    canvasOpts.transparent = true;

    const el = canvas(canvasOpts, widgetKind);
    const handle = el.handle;

    if (opts.scrollbar !== undefined) {
        symbols.IupStoreAttribute(handle, "SCROLLBAR", normalizeScrollbar(opts.scrollbar));
    }
    if (opts.scrollAutoHide !== undefined) {
        symbols.IupStoreAttribute(handle, "YAUTOHIDE", opts.scrollAutoHide ? "YES" : "NO");
    }
    for (const [key, attribute] of Object.entries(SCROLLBAR_ATTRIBUTES)) {
        if (opts[key] !== undefined) {
            setScrollbarAttribute(handle, attribute, opts[key]);
        }
    }

    let hasExplicitElementSize =
        (opts.size !== undefined && opts.size !== null && opts.size !== "") ||
        (opts.rastersize !== undefined && opts.rastersize !== null && opts.rastersize !== "");
    let nameStr = opts.name !== undefined ? String(opts.name) : "";
    if (nameStr) symbols.IupStoreAttribute(handle, "NAME", nameStr);

    let textStr = opts.text !== undefined ? String(opts.text) : "";
    let iconInput = opts.icon !== undefined ? opts.icon : null;
    let iconSpec = normalizeIcon(iconInput);
    let classNameStr = opts.className !== undefined ? String(opts.className) : "";
    let localSheet = opts.styleSheet || null;
    let checkable = Boolean(opts.checkable);
    let managedByMvu = Boolean(opts._mvu);

    const interaction = {
        hover: false,
        active: false,
        checked: Boolean(opts.checked),
        focused: false,
        disabled: Boolean(opts.disabled),
    };

    let clickHandler = typeof opts.onClick === "function" ? opts.onClick : null;
    let changeHandler = typeof opts.onChange === "function" ? opts.onChange : null;
    let paintHandler = typeof opts.onPaint === "function" ? opts.onPaint : null;
    let userPointerDown = typeof opts.onPointerDown === "function" ? opts.onPointerDown : null;
    let userPointerUp = typeof opts.onPointerUp === "function" ? opts.onPointerUp : null;
    let userPointerMove = typeof opts.onPointerMove === "function" ? opts.onPointerMove : null;
    let userPointerEnter = typeof opts.onPointerEnter === "function" ? opts.onPointerEnter : null;
    let userPointerLeave = typeof opts.onPointerLeave === "function" ? opts.onPointerLeave : null;
    let userWheel = typeof opts.onWheel === "function" ? opts.onWheel : null;
    let userScroll = typeof opts.onScroll === "function" ? opts.onScroll : null;
    let userFocus = typeof opts.onFocus === "function" ? opts.onFocus : null;
    let userBlur = typeof opts.onBlur === "function" ? opts.onBlur : null;
    let userMap = typeof opts.onMap === "function" ? opts.onMap : null;
    let userKey = typeof opts.onKey === "function" ? opts.onKey : null;

    // Style layers & reactive Proxy bookkeeping
    let styleLayers = [];
    let publicStyleValue = null;
    let reactiveUnsubs = [];
    let mapped = false;
    let inPaint = false;
    let lastAutoSize = null;
    let lastCursor = null;
    let lastWidth = 0;
    let lastHeight = 0;

    function clearReactiveUnsubs() {
        for (const off of reactiveUnsubs) off();
        reactiveUnsubs = [];
    }

    function onStyleInvalidated() {
        if (el.destroyed) return;
        updateSizing();
        el.redraw();
    }

    function setStyleInput(nextStyle) {
        clearReactiveUnsubs();

        if (nextStyle === null || nextStyle === undefined) {
            const owned = createOwnedReactiveStyle({}, onStyleInvalidated);
            styleLayers = [owned.raw];
            publicStyleValue = owned.proxy;
            return;
        }

        if (Array.isArray(nextStyle)) {
            const layers = [];
            const exposed = [];
            for (const item of nextStyle) {
                if (!item) continue;
                if (isReactiveStyle(item)) {
                    reactiveUnsubs.push(subscribeReactiveStyle(item, onStyleInvalidated));
                    layers.push(item);
                    exposed.push(item);
                } else if (typeof item === "string") {
                    const owned = createOwnedReactiveStyle(
                        parseInlineCss(item),
                        onStyleInvalidated,
                    );
                    layers.push(owned.raw);
                    exposed.push(owned.proxy);
                } else if (typeof item === "object") {
                    const owned = createOwnedReactiveStyle(item, onStyleInvalidated);
                    layers.push(owned.raw);
                    exposed.push(owned.proxy);
                }
            }
            styleLayers = layers;
            publicStyleValue = exposed;
            return;
        }

        if (isReactiveStyle(nextStyle)) {
            reactiveUnsubs.push(subscribeReactiveStyle(nextStyle, onStyleInvalidated));
            styleLayers = [nextStyle];
            publicStyleValue = nextStyle;
            return;
        }

        const owned = createOwnedReactiveStyle(nextStyle, onStyleInvalidated);
        styleLayers = [owned.raw];
        publicStyleValue = owned.proxy;
    }

    function resolveCurrentStyle(stateOverride) {
        return computeSurfaceStyle({
            name: nameStr,
            className: classNameStr,
            state: stateOverride || interaction,
            styleLayers,
            localSheet,
            theme,
        });
    }

    function estimateTextSize(text, resolved) {
        if (!text) return { width: 0, height: 0 };
        if (mapped) {
            const measured = measureTextOnHandle(handle, text, resolved.font);
            if (measured.width > 0 || measured.height > 0) return measured;
        }
        const fontSize = resolved.fontSize || 13;
        const boldBoost =
            resolved.fontWeight === "bold" || Number(resolved.fontWeight) >= 600 ? 1.07 : 1;
        return {
            width: Math.ceil(text.length * fontSize * 0.62 * boldBoost),
            height: Math.ceil(fontSize * 1.35),
        };
    }

    function updateSizing(refreshDialog = false) {
        if (el.destroyed) return false;
        const resolved = resolveCurrentStyle({
            hover: false,
            active: false,
            checked: interaction.checked,
            focused: false,
            disabled: interaction.disabled,
        });

        // Apply cursor immediately when not overridden.
        const currentResolved = resolveCurrentStyle();
        if (currentResolved.cursor !== lastCursor) {
            lastCursor = currentResolved.cursor;
            symbols.IupStoreAttribute(handle, "CURSOR", lastCursor);
        }

        // Dynamically reflect explicit RASTERSIZE / USERSIZE changes (including raw el.set calls).
        const currentUserSize = symbols.IupGetAttribute(handle, "USERSIZE");
        if (!hasExplicitElementSize && currentUserSize && currentUserSize !== lastAutoSize) {
            hasExplicitElementSize = true;
            lastAutoSize = null;
        } else if (hasExplicitElementSize && !currentUserSize) {
            hasExplicitElementSize = false;
            lastAutoSize = null;
        }
        if (hasExplicitElementSize) return false;

        let targetW = resolved.width;
        let targetH = resolved.height;

        if (targetW === null || targetH === null) {
            const textSize = estimateTextSize(textStr, resolved);
            const hasIcon = Boolean(iconSpec);
            const hasText = textStr.length > 0;
            const iconSize = hasIcon ? iconSpec.size : 0;
            const gap = hasIcon && hasText ? resolved.gap : 0;
            const isColumn =
                resolved.flexDirection === "column" || resolved.flexDirection === "column-reverse";

            const contentW = isColumn
                ? Math.max(iconSize, textSize.width)
                : iconSize + textSize.width + gap;
            const contentH = isColumn
                ? iconSize + textSize.height + gap
                : Math.max(iconSize, textSize.height);

            const [pt, pr, pb, pl] = resolved.padding;
            const bw = resolved.border.style !== "none" ? resolved.border.width : 0;

            if (targetW === null) {
                targetW = Math.max(resolved.minWidth, Math.ceil(contentW + pl + pr + bw * 2) + 2);
            }
            if (targetH === null) {
                targetH = Math.max(resolved.minHeight, Math.ceil(contentH + pt + pb + bw * 2) + 2);
            }
        }

        const sizeStr = `${Math.max(1, Math.ceil(targetW))}x${Math.max(1, Math.ceil(targetH))}`;
        if (sizeStr !== lastAutoSize) {
            lastAutoSize = sizeStr;
            symbols.IupStoreAttribute(handle, "RASTERSIZE", sizeStr);
            if (refreshDialog && mapped) {
                const doRefresh = () => {
                    if (el.destroyed) return;
                    const dlg = symbols.IupGetDialog(handle);
                    if (dlg) symbols.IupRefresh(dlg);
                };
                if (inPaint) {
                    queueMicrotask(doRefresh);
                } else {
                    doRefresh();
                }
            }
            return true;
        }
        return false;
    }

    function triggerActivate(ev) {
        if (interaction.disabled) return;
        if (checkable) {
            const nextChecked = !interaction.checked;
            if (!managedByMvu) {
                interaction.checked = nextChecked;
            }
            if (changeHandler) {
                changeHandler({ target: el, checked: nextChecked });
            }
        }
        if (clickHandler) {
            clickHandler({
                target: el,
                x: ev && ev.x !== undefined ? ev.x : 0,
                y: ev && ev.y !== undefined ? ev.y : 0,
                button: ev && ev.button !== undefined ? ev.button : 1,
                shift: Boolean(ev && ev.shift),
                ctrl: Boolean(ev && ev.ctrl),
                alt: Boolean(ev && ev.alt),
                meta: Boolean(ev && ev.meta),
            });
        }
    }

    function paintSurface(g, ev) {
        const w = ev.width;
        const h = ev.height;
        lastWidth = w;
        lastHeight = h;

        inPaint = true;
        try {
            const resolved = resolveCurrentStyle();
            if (resolved.cursor !== lastCursor) {
                lastCursor = resolved.cursor;
                symbols.IupStoreAttribute(handle, "CURSOR", lastCursor);
            }

            // 1. Backing buffer is cleared to transparent at IupDrawBegin via `_ONDE_TRANSPARENT`
            //    (universal across Cocoa, GTK, and Win32 backends) so rounded corners & alpha fills
            //    composite cleanly over cards, frames, tabs, and dialogs without painting DLGBGCOLOR.

            // 2. Optional opacity layer
            const useOpacity = resolved.opacity < 1;
            if (useOpacity) {
                g.saveLayer(resolved.opacity);
            }

            const radius = parseRadius(resolved.borderRadiusRaw, w, h);

            // 3. Background fill (solid or gradient, clipped to borderRadius)
            const bg = resolved.background;
            if (bg) {
                if (bg.type === "solid") {
                    if (bg.color && bg.color.a > 0) {
                        g.fillStyle = bg.color;
                        if (radius > 0) g.fillRoundRect(0, 0, w, h, radius);
                        else g.fillRect(0, 0, w, h);
                    }
                } else if (bg.type === "linear") {
                    g.save();
                    if (radius > 0) g.clipRoundRect(0, 0, w, h, radius);
                    else g.clipRect(0, 0, w, h);
                    g.linearGradient(0, 0, w, h, bg.angle, bg.stops);
                    g.restore();
                } else if (bg.type === "radial") {
                    g.save();
                    if (radius > 0) g.clipRoundRect(0, 0, w, h, radius);
                    else g.clipRect(0, 0, w, h);
                    g.radialGradient(w / 2, h / 2, Math.hypot(w / 2, h / 2), bg.stops);
                    g.restore();
                }
            }

            // 4. Border stroke
            const border = resolved.border;
            const bw = border && border.style !== "none" && border.width > 0 ? border.width : 0;
            if (bw > 0 && border.color && border.color.a > 0) {
                const inset = Math.floor(bw / 2);
                g.strokeStyle = border.color;
                g.lineWidth = bw;
                g.lineStyle = border.style;
                const innerR = Math.max(0, radius - inset);
                if (innerR > 0) {
                    g.strokeRoundRect(inset, inset, w - inset * 2, h - inset * 2, innerR);
                } else {
                    g.strokeRect(inset, inset, w - inset * 2, h - inset * 2);
                }
            }

            // 5. Content (icon + text)
            const [pt, pr, pb, pl] = resolved.padding;
            const contentRect = {
                x: pl + bw,
                y: pt + bw,
                width: Math.max(0, w - pl - pr - bw * 2),
                height: Math.max(0, h - pt - pb - bw * 2),
            };

            if (iconSpec || textStr) {
                g.font = resolved.font;
                const textSize = textStr
                    ? g.measureText(textStr, resolved.font)
                    : { width: 0, height: 0 };
                const placed = layoutContent(contentRect, iconSpec, textSize, resolved);

                if (iconSpec && placed.icon) {
                    if (iconSpec.kind === "svg") {
                        g.fillStyle = iconSpec.color || resolved.color;
                        g.fillSvgPath(iconSpec.svg, {
                            x: placed.icon.x,
                            y: placed.icon.y,
                            width: placed.icon.w,
                            height: placed.icon.h,
                            viewBox: iconSpec.viewBox,
                        });
                    } else if (iconSpec.kind === "rgba") {
                        g.blitRGBA(
                            iconSpec.rgba,
                            placed.icon.x,
                            placed.icon.y,
                            placed.icon.w,
                            placed.icon.h,
                            iconSpec.width,
                            iconSpec.height,
                        );
                    }
                }

                if (textStr && placed.text) {
                    g.fillStyle = resolved.color;
                    g.font = resolved.font;
                    g.textAlign = "left";
                    g.fillText(
                        textStr,
                        placed.text.x,
                        placed.text.y,
                        placed.text.w + 2,
                        placed.text.h + 2,
                    );
                }
            }

            // 6. Custom paint hook
            if (paintHandler) {
                paintHandler(g, {
                    target: el,
                    width: w,
                    height: h,
                    contentRect,
                    state: { ...interaction },
                    style: resolved,
                    theme,
                });
            }

            // 7. Focus outline
            if (interaction.focused && !interaction.disabled) {
                const ol = resolved.outline;
                if (ol && ol.style !== "none" && ol.width > 0 && ol.color && ol.color.a > 0) {
                    const halfStroke = Math.max(1, Math.floor(ol.width / 2));
                    const rawOffset = Number.isFinite(ol.offset) ? Math.round(ol.offset) : 0;
                    const maxInset = Math.max(0, Math.floor((Math.min(w, h) - 1) / 2));
                    const inset = Math.min(maxInset, Math.max(halfStroke, halfStroke + rawOffset));
                    const rw = w - inset * 2;
                    const rh = h - inset * 2;
                    if (rw > 0 && rh > 0) {
                        g.strokeStyle = ol.color;
                        g.lineWidth = ol.width;
                        g.lineStyle = ol.style;
                        if (radius > 0) {
                            g.strokeRoundRect(inset, inset, rw, rh, Math.max(0, radius - inset));
                        } else {
                            g.strokeRect(inset, inset, rw, rh);
                        }
                    }
                } else if (!resolved.hasExplicitFocusRule) {
                    g.focusRect(1, 1, Math.max(1, w - 2), Math.max(1, h - 2));
                }
            }

            // 8. Restore opacity layer
            if (useOpacity) {
                g.restore();
            }
        } finally {
            inPaint = false;
        }
    }

    // Initialize style & sizing
    setStyleInput(opts.style);
    updateSizing(false);

    // Wire canvas draw & interaction callbacks.
    // Re-measure text & refresh layout BEFORE IupDrawBegin so IupRefresh never runs inside an
    // active IupDrawBegin/IupDrawEnd frame and the first paint uses the final dimensions.
    el._raw._setBeforePaint(() => {
        if (!mapped) {
            const drawSize = symbols.IupGetAttribute(handle, "DRAWSIZE");
            if (drawSize) {
                const parts = drawSize.split("x");
                if (Number(parts[0]) > 0 && Number(parts[1]) > 0) {
                    mapped = true;
                    updateSizing(true);
                }
            }
        }
    });
    el.onDraw = paintSurface;

    attachEvent(el, "map", (ev) => {
        mapped = true;
        updateSizing(true);
        el.redraw();
        if (userMap) userMap(ev);
    });

    attachEvent(el, "pointerenter", (ev) => {
        if (!interaction.hover) {
            interaction.hover = true;
            el.redraw();
        }
        if (userPointerEnter) userPointerEnter(ev);
    });

    attachEvent(el, "pointerleave", (ev) => {
        if (interaction.hover) {
            interaction.hover = false;
            el.redraw();
        }
        if (userPointerLeave) userPointerLeave(ev);
    });

    el.onPointerDown = (ev) => {
        if (userPointerDown) userPointerDown(ev);
        if (ev.button === 1 && !interaction.disabled) {
            interaction.active = true;
            el.redraw();
        }
    };

    el.onPointerUp = (ev) => {
        if (userPointerUp) userPointerUp(ev);
        if (ev.button === 1 && interaction.active) {
            interaction.active = false;
            const inBounds =
                ev.x >= 0 &&
                ev.y >= 0 &&
                (lastWidth <= 0 || (ev.x <= lastWidth && ev.y <= lastHeight));
            if (!interaction.disabled && inBounds) {
                triggerActivate(ev);
            }
            el.redraw();
        }
    };

    attachEvent(el, "pointermove", (ev) => {
        if (userPointerMove) userPointerMove(ev);
    });

    attachEvent(el, "wheel", (ev) => {
        if (userWheel) userWheel(ev);
    });

    attachEvent(el, "scroll", (ev) => {
        if (userScroll) userScroll(ev);
        else el.redraw();
    });

    attachEvent(el, "focus", (ev) => {
        if (!interaction.focused) {
            interaction.focused = true;
            el.redraw();
        }
        if (userFocus) userFocus(ev);
    });

    attachEvent(el, "blur", (ev) => {
        if (interaction.focused || interaction.active) {
            interaction.focused = false;
            interaction.active = false;
            el.redraw();
        }
        if (userBlur) userBlur(ev);
    });

    attachEvent(el, "key", (ev) => {
        if (userKey) userKey(ev);
        if (
            interaction.focused &&
            !interaction.disabled &&
            (ev.key === KEY_SPACE || ev.key === KEY_CR)
        ) {
            triggerActivate(ev);
            el.redraw();
        }
    });

    // Subscribe to global theme changes & clean up on destroy()
    const unsubTheme = theme._subscribeSurface(() => {
        onStyleInvalidated();
    });
    el._raw._destroyHooks.push(() => {
        unsubTheme();
        clearReactiveUnsubs();
    });

    function setExplicitSize(val) {
        if (val === null || val === undefined || val === "") {
            hasExplicitElementSize = false;
            lastAutoSize = null;
            symbols.IupStoreAttribute(handle, "RASTERSIZE", null);
            updateSizing(true);
        } else {
            hasExplicitElementSize = true;
            lastAutoSize = null;
            symbols.IupStoreAttribute(handle, "RASTERSIZE", String(val));
            if (mapped) {
                const doRefresh = () => {
                    if (el.destroyed) return;
                    const dlg = symbols.IupGetDialog(handle);
                    if (dlg) symbols.IupRefresh(dlg);
                };
                if (inPaint) queueMicrotask(doRefresh);
                else doRefresh();
            }
        }
        el.redraw();
    }

    // Expose typed reactive surface properties directly on the underlying Element instance.
    Object.defineProperties(el._raw, {
        size: {
            get: () => {
                const raw = symbols.IupGetAttribute(handle, "RASTERSIZE");
                return raw === null ? undefined : raw;
            },
            set: setExplicitSize,
            enumerable: true,
        },
        rastersize: {
            get: () => {
                const raw = symbols.IupGetAttribute(handle, "RASTERSIZE");
                return raw === null ? undefined : raw;
            },
            set: setExplicitSize,
            enumerable: true,
        },
        name: {
            get: () => nameStr,
            set: (val) => {
                const next = val === null || val === undefined ? "" : String(val);
                if (next === nameStr) return;
                nameStr = next;
                symbols.IupStoreAttribute(handle, "NAME", nameStr || null);
                onStyleInvalidated();
            },
            enumerable: true,
        },
        text: {
            get: () => textStr,
            set: (val) => {
                const next = val === null || val === undefined ? "" : String(val);
                if (next === textStr) return;
                textStr = next;
                updateSizing(true);
                el.redraw();
            },
            enumerable: true,
        },
        icon: {
            get: () => iconInput,
            set: (val) => {
                iconInput = val || null;
                iconSpec = normalizeIcon(iconInput);
                updateSizing(true);
                el.redraw();
            },
            enumerable: true,
        },
        style: {
            get: () => publicStyleValue,
            set: (val) => {
                setStyleInput(val);
                updateSizing(true);
                el.redraw();
            },
            enumerable: true,
        },
        className: {
            get: () => classNameStr,
            set: (val) => {
                const next = val === null || val === undefined ? "" : String(val);
                if (next === classNameStr) return;
                classNameStr = next;
                onStyleInvalidated();
            },
            enumerable: true,
        },
        styleSheet: {
            get: () => localSheet,
            set: (val) => {
                if (val === localSheet) return;
                localSheet = val || null;
                onStyleInvalidated();
            },
            enumerable: true,
        },
        checkable: {
            get: () => checkable,
            set: (val) => {
                checkable = Boolean(val);
            },
            enumerable: true,
        },
        checked: {
            get: () => interaction.checked,
            set: (val) => {
                const next = Boolean(val);
                if (next === interaction.checked) return;
                interaction.checked = next;
                el.redraw();
            },
            enumerable: true,
        },
        disabled: {
            get: () => interaction.disabled,
            set: (val) => {
                const next = Boolean(val);
                if (next === interaction.disabled) return;
                interaction.disabled = next;
                if (next) interaction.active = false;
                el.redraw();
            },
            enumerable: true,
        },
        state: {
            get: () => ({ ...interaction }),
            enumerable: true,
        },
        onClick: {
            get: () => clickHandler,
            set: (fn) => {
                clickHandler = typeof fn === "function" ? fn : null;
            },
            enumerable: true,
        },
        onChange: {
            get: () => changeHandler,
            set: (fn) => {
                changeHandler = typeof fn === "function" ? fn : null;
            },
            enumerable: true,
        },
        onPaint: {
            get: () => paintHandler,
            set: (fn) => {
                paintHandler = typeof fn === "function" ? fn : null;
                el.redraw();
            },
            enumerable: true,
        },
        onPointerDown: {
            get: () => userPointerDown,
            set: (fn) => {
                userPointerDown = typeof fn === "function" ? fn : null;
            },
            enumerable: true,
        },
        onPointerUp: {
            get: () => userPointerUp,
            set: (fn) => {
                userPointerUp = typeof fn === "function" ? fn : null;
            },
            enumerable: true,
        },
        onPointerMove: {
            get: () => userPointerMove,
            set: (fn) => {
                userPointerMove = typeof fn === "function" ? fn : null;
            },
            enumerable: true,
        },
        onPointerEnter: {
            get: () => userPointerEnter,
            set: (fn) => {
                userPointerEnter = typeof fn === "function" ? fn : null;
            },
            enumerable: true,
        },
        onPointerLeave: {
            get: () => userPointerLeave,
            set: (fn) => {
                userPointerLeave = typeof fn === "function" ? fn : null;
            },
            enumerable: true,
        },
        onWheel: {
            get: () => userWheel,
            set: (fn) => {
                userWheel = typeof fn === "function" ? fn : null;
            },
            enumerable: true,
        },
        onScroll: {
            get: () => userScroll,
            set: (fn) => {
                userScroll = typeof fn === "function" ? fn : null;
            },
            enumerable: true,
        },
        onFocus: {
            get: () => userFocus,
            set: (fn) => {
                userFocus = typeof fn === "function" ? fn : null;
            },
            enumerable: true,
        },
        onBlur: {
            get: () => userBlur,
            set: (fn) => {
                userBlur = typeof fn === "function" ? fn : null;
            },
            enumerable: true,
        },
        onMap: {
            get: () => userMap,
            set: (fn) => {
                userMap = typeof fn === "function" ? fn : null;
            },
            enumerable: true,
        },
        onKey: {
            get: () => userKey,
            set: (fn) => {
                userKey = typeof fn === "function" ? fn : null;
            },
            enumerable: true,
        },
        on: {
            value(event, handler) {
                const key = String(event).replace(/^on/i, "").toLowerCase();
                if (key === "map" || key === "map_cb") {
                    el.onMap = handler;
                    return el;
                }
                if (key === "pointerenter" || key === "enterwindow" || key === "enterwindow_cb") {
                    el.onPointerEnter = handler;
                    return el;
                }
                if (key === "pointerleave" || key === "leavewindow" || key === "leavewindow_cb") {
                    el.onPointerLeave = handler;
                    return el;
                }
                if (key === "focus" || key === "getfocus" || key === "getfocus_cb") {
                    el.onFocus = handler;
                    return el;
                }
                if (key === "blur" || key === "killfocus" || key === "killfocus_cb") {
                    el.onBlur = handler;
                    return el;
                }
                if (key === "pointermove" || key === "motion" || key === "motion_cb") {
                    el.onPointerMove = handler;
                    return el;
                }
                if (key === "wheel" || key === "wheel_cb") {
                    el.onWheel = handler;
                    return el;
                }
                if (key === "key" || key === "k_any") {
                    el.onKey = handler;
                    return el;
                }
                attachEvent(el, event, handler);
                return el;
            },
            enumerable: false,
            configurable: true,
        },
        off: {
            value(event) {
                return el.on(event, null);
            },
            enumerable: false,
            configurable: true,
        },
        _setManagedByMvu: {
            value: (flag) => {
                managedByMvu = Boolean(flag);
            },
            enumerable: false,
        },
    });

    for (const [key, attribute] of Object.entries(SCROLLBAR_ATTRIBUTES)) {
        Object.defineProperty(el._raw, key, {
            enumerable: true,
            get: () => {
                const raw = symbols.IupGetAttribute(handle, attribute);
                if (raw === null || raw === undefined) return undefined;
                const value = Number(raw);
                return Number.isFinite(value) ? value : raw;
            },
            set: (value) => {
                setScrollbarAttribute(handle, attribute, value);
            },
        });
    }
    Object.defineProperty(el._raw, "scrollbar", {
        enumerable: true,
        get: () => {
            const raw = symbols.IupGetAttribute(handle, "SCROLLBAR");
            const value = String(raw || "NO").toUpperCase();
            if (value === "YES") return "both";
            if (value === "VERTICAL") return "vertical";
            if (value === "HORIZONTAL") return "horizontal";
            return "none";
        },
        set: (value) => {
            symbols.IupStoreAttribute(handle, "SCROLLBAR", normalizeScrollbar(value));
        },
    });
    Object.defineProperty(el._raw, "scrollAutoHide", {
        enumerable: true,
        get: () =>
            String(symbols.IupGetAttribute(handle, "YAUTOHIDE") || "").toUpperCase() === "YES",
        set: (value) => {
            symbols.IupStoreAttribute(handle, "YAUTOHIDE", value ? "YES" : "NO");
        },
    });

    return el;
}

module.exports = { surface };
