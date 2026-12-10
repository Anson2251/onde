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

function surface(textOrOptions, maybeOptions) {
    let opts;
    if (typeof textOrOptions === "string") {
        opts = { ...(maybeOptions || {}), text: textOrOptions };
    } else {
        opts = { ...(textOrOptions || {}) };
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
        "border",
    ];
    for (const k of passThroughKeys) {
        if (opts[k] !== undefined) canvasOpts[k] = opts[k];
    }
    canvasOpts.canFocus = opts.canFocus !== undefined ? Boolean(opts.canFocus) : true;
    canvasOpts.border = false;
    canvasOpts.transparent = true;

    const el = canvas(canvasOpts, "surface");
    const handle = el.handle;

    const hasExplicitElementSize = opts.size !== undefined || opts.rastersize !== undefined;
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
    let userWheel = typeof opts.onWheel === "function" ? opts.onWheel : null;
    let userKey = typeof opts.onKey === "function" ? opts.onKey : null;

    // Style layers & reactive Proxy bookkeeping
    let styleLayers = [];
    let publicStyleValue = null;
    let reactiveUnsubs = [];
    let mapped = false;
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
                    const owned = createOwnedReactiveStyle(parseInlineCss(item), onStyleInvalidated);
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
        if (el.destroyed) return;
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

        if (hasExplicitElementSize) return;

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
                const dlg = symbols.IupGetDialog(handle);
                if (dlg) symbols.IupRefresh(dlg);
            }
        }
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

        if (!mapped && w > 0 && h > 0) {
            mapped = true;
            updateSizing(true);
        }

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
            const textSize = textStr ? g.measureText(textStr, resolved.font) : { width: 0, height: 0 };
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
                g.fillText(textStr, placed.text.x, placed.text.y, placed.text.w + 2, placed.text.h + 2);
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
                const inset = Math.max(1, Math.floor(ol.width / 2));
                g.strokeStyle = ol.color;
                g.lineWidth = ol.width;
                g.lineStyle = ol.style;
                if (radius > 0) {
                    g.strokeRoundRect(inset, inset, w - inset * 2, h - inset * 2, Math.max(0, radius - inset));
                } else {
                    g.strokeRect(inset, inset, w - inset * 2, h - inset * 2);
                }
            } else if (!resolved.hasExplicitFocusRule) {
                g.focusRect(1, 1, Math.max(1, w - 2), Math.max(1, h - 2));
            }
        }

        // 8. Restore opacity layer
        if (useOpacity) {
            g.restore();
        }
    }

    // Initialize style & sizing
    setStyleInput(opts.style);
    updateSizing(false);

    // Wire canvas draw & interaction callbacks
    el.onDraw = paintSurface;

    attachEvent(el, "map", () => {
        mapped = true;
        updateSizing(true);
        el.redraw();
    });

    attachEvent(el, "pointerenter", () => {
        if (!interaction.hover) {
            interaction.hover = true;
            el.redraw();
        }
    });

    attachEvent(el, "pointerleave", () => {
        if (interaction.hover) {
            interaction.hover = false;
            el.redraw();
        }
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
                ev.x >= 0 && ev.y >= 0 && (lastWidth <= 0 || (ev.x <= lastWidth && ev.y <= lastHeight));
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

    attachEvent(el, "focus", () => {
        if (!interaction.focused) {
            interaction.focused = true;
            el.redraw();
        }
    });

    attachEvent(el, "blur", () => {
        if (interaction.focused || interaction.active) {
            interaction.focused = false;
            interaction.active = false;
            el.redraw();
        }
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

    // Expose typed reactive surface properties directly on the underlying Element instance.
    Object.defineProperties(el._raw, {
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
        onWheel: {
            get: () => userWheel,
            set: (fn) => {
                userWheel = typeof fn === "function" ? fn : null;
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
        _setManagedByMvu: {
            value: (flag) => {
                managedByMvu = Boolean(flag);
            },
            enumerable: false,
        },
    });

    return el;
}

module.exports = { surface };
