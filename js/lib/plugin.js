"use strict";

// `onde:plugin` — read-only introspection over installed plugin roots (ADR-0012 §3.2).
//
// Plain JavaScript over `fs` plus two boot-frozen facts from `__ln_host.pluginMeta()`: the ordered
// plugin roots and this binary's Rust target triple. Never calls `dlopen`, never evaluates a
// plugin's glue module, and gates all filesystem reads through normal `fs.read` permissions.

const fs = require("fs");
const path = require("path");
const { coded, invalidArgType } = require("internal/errors");

const host = globalThis.__ln_host;
const meta =
    host !== undefined && host !== null && typeof host.pluginMeta === "function"
        ? host.pluginMeta()
        : { target: "", roots: [] };

const HOST_TARGET = typeof meta.target === "string" ? meta.target : "";
const BOOT_ROOTS = Object.freeze(
    Array.isArray(meta.roots)
        ? meta.roots.map((r) => Object.freeze({ dir: String(r.dir), builtin: Boolean(r.builtin) }))
        : [],
);
const ONDE_VERSION =
    host !== undefined && host !== null && typeof host.version === "string"
        ? host.version.replace(/^v/, "")
        : "0.0.0";

function pluginNotFound(id) {
    return coded(Error, "ERR_PLUGIN_NOT_FOUND", `Cannot find plugin '${id}'`);
}

function errorLabel(error) {
    if (error && typeof error === "object" && typeof error.code === "string") return error.code;
    return error instanceof Error ? error.message : String(error);
}

// --- compact semver matcher for `engines.onde` -------------------------------------------------

function parseSemver(input) {
    if (typeof input !== "string") return null;
    const match =
        /^v?(\d+)(?:\.(\d+))?(?:\.(\d+))?(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(
            input.trim(),
        );
    if (!match) return null;
    return {
        major: Number(match[1]),
        minor: match[2] === undefined ? 0 : Number(match[2]),
        patch: match[3] === undefined ? 0 : Number(match[3]),
        hasMinor: match[2] !== undefined,
        hasPatch: match[3] !== undefined,
        pre: match[4] || "",
    };
}

function comparePrerelease(aPre, bPre) {
    const aParts = aPre.split(".");
    const bParts = bPre.split(".");
    const len = Math.min(aParts.length, bParts.length);
    for (let i = 0; i < len; i += 1) {
        const aPart = aParts[i];
        const bPart = bParts[i];
        if (aPart === bPart) continue;
        const aNum = /^\d+$/.test(aPart);
        const bNum = /^\d+$/.test(bPart);
        if (aNum && bNum) {
            const aVal = BigInt(aPart);
            const bVal = BigInt(bPart);
            if (aVal !== bVal) return aVal < bVal ? -1 : 1;
            continue;
        }
        if (aNum !== bNum) return aNum ? -1 : 1;
        return aPart < bPart ? -1 : 1;
    }
    if (aParts.length === bParts.length) return 0;
    return aParts.length < bParts.length ? -1 : 1;
}

function compareSemver(a, b) {
    if (a.major !== b.major) return a.major < b.major ? -1 : 1;
    if (a.minor !== b.minor) return a.minor < b.minor ? -1 : 1;
    if (a.patch !== b.patch) return a.patch < b.patch ? -1 : 1;
    if (a.pre === b.pre) return 0;
    if (a.pre === "") return 1;
    if (b.pre === "") return -1;
    return comparePrerelease(a.pre, b.pre);
}

function matchesComparator(ver, token) {
    if (token === "*" || token === "x" || token === "X" || token === "") return true;
    const opMatch = /^(>=|<=|>|<|=|\^|~)?(.+)$/.exec(token);
    if (!opMatch) return false;
    const op = opMatch[1] || "=";
    const target = parseSemver(opMatch[2]);
    if (!target) return false;
    if (op === "^") {
        if (compareSemver(ver, target) < 0) return false;
        const upper =
            target.major > 0
                ? { major: target.major + 1, minor: 0, patch: 0, pre: "" }
                : target.minor > 0
                  ? { major: 0, minor: target.minor + 1, patch: 0, pre: "" }
                  : { major: 0, minor: 0, patch: target.patch + 1, pre: "" };
        return compareSemver(ver, upper) < 0;
    }
    if (op === "~") {
        if (compareSemver(ver, target) < 0) return false;
        const upper = target.hasMinor
            ? { major: target.major, minor: target.minor + 1, patch: 0, pre: "" }
            : { major: target.major + 1, minor: 0, patch: 0, pre: "" };
        return compareSemver(ver, upper) < 0;
    }
    const cmp = compareSemver(ver, target);
    if (op === ">=") return cmp >= 0;
    if (op === "<=") return cmp <= 0;
    if (op === ">") return cmp > 0;
    if (op === "<") return cmp < 0;
    return cmp === 0;
}

function satisfiesRange(versionStr, range) {
    const ver = parseSemver(versionStr);
    if (!ver || typeof range !== "string") return true;
    const trimmed = range.trim();
    if (trimmed === "" || trimmed === "*") return true;
    for (const branch of trimmed.split("||")) {
        const tokens = branch.trim().split(/\s+/).filter(Boolean);
        if (tokens.length === 0) continue;
        if (tokens.every((token) => matchesComparator(ver, token))) return true;
    }
    return false;
}

// --- filesystem scanning -----------------------------------------------------------------------

function readManifest(pluginDir) {
    const manifestPath = path.join(pluginDir, "onde.plugin.json");
    try {
        const text = fs.readFileSync(manifestPath, "utf8");
        const parsed = JSON.parse(text);
        return { manifest: parsed, unreadable: false };
    } catch (error) {
        if (error && error.code === "ENOENT") {
            return { manifest: null, unreadable: false };
        }
        return { manifest: null, unreadable: true };
    }
}

function scanRootEntries(rootDir) {
    let entries;
    try {
        entries = fs.readdirSync(rootDir).toSorted();
    } catch (error) {
        if (error && error.code === "ENOENT") {
            return { error: null, plugins: [] };
        }
        return { error: errorLabel(error), plugins: [] };
    }

    const found = [];
    for (const name of entries) {
        if (name.startsWith(".")) continue;
        const full = path.join(rootDir, name);
        let st;
        try {
            st = fs.statSync(full);
        } catch (error) {
            if (error && (error.code === "ENOENT" || error.code === "ELOOP")) {
                continue;
            }
            if (!name.startsWith("@")) {
                found.push({ id: name, dir: full, unreadable: true });
            }
            continue;
        }
        if (!st.isDirectory()) continue;

        if (name.startsWith("@")) {
            let scoped;
            try {
                scoped = fs.readdirSync(full).toSorted();
            } catch {
                continue;
            }
            for (const child of scoped) {
                if (child.startsWith(".")) continue;
                const childDir = path.join(full, child);
                let childStat;
                try {
                    childStat = fs.statSync(childDir);
                } catch (error) {
                    if (error && (error.code === "ENOENT" || error.code === "ELOOP")) {
                        continue;
                    }
                    found.push({ id: `${name}/${child}`, dir: childDir, unreadable: true });
                    continue;
                }
                if (childStat.isDirectory()) {
                    found.push({ id: `${name}/${child}`, dir: childDir, unreadable: false });
                }
            }
        } else {
            found.push({ id: name, dir: full, unreadable: false });
        }
    }

    return { error: null, plugins: found };
}

// --- public API --------------------------------------------------------------------------------

function roots() {
    const out = BOOT_ROOTS.map((root) => {
        const scan = scanRootEntries(root.dir);
        return Object.freeze({
            dir: root.dir,
            builtin: root.builtin,
            error: scan.error,
        });
    });
    return Object.freeze(out);
}

function list() {
    const seenIds = new Set();
    const records = [];

    for (const root of BOOT_ROOTS) {
        const scan = scanRootEntries(root.dir);
        if (scan.error !== null) continue;

        for (const entry of scan.plugins) {
            const active = !seenIds.has(entry.id);
            seenIds.add(entry.id);

            let manifestData = null;
            let unreadable = entry.unreadable;
            if (!unreadable) {
                const read = readManifest(entry.dir);
                manifestData = read.manifest;
                unreadable = read.unreadable;
            }

            let usable = true;
            let reason = null;
            if (unreadable) {
                usable = false;
                reason = "unreadable";
            } else if (!active) {
                usable = false;
                reason = "shadowed";
            } else if (
                manifestData !== null &&
                typeof manifestData.target === "string" &&
                manifestData.target !== "any" &&
                HOST_TARGET !== "" &&
                manifestData.target !== HOST_TARGET
            ) {
                usable = false;
                reason = "target";
            } else if (
                manifestData !== null &&
                manifestData.engines &&
                typeof manifestData.engines.onde === "string" &&
                !satisfiesRange(ONDE_VERSION, manifestData.engines.onde)
            ) {
                usable = false;
                reason = "engine";
            }

            records.push(
                Object.freeze({
                    id: entry.id,
                    dir: entry.dir,
                    manifest: manifestData,
                    active,
                    usable,
                    reason,
                    builtin: root.builtin,
                }),
            );
        }
    }

    return records;
}

function findActive(id) {
    if (typeof id !== "string" || id.length === 0) {
        throw invalidArgType("id", "non-empty string", id);
    }
    const records = list();
    const match = records.find((r) => r.id === id && r.active);
    if (match === undefined) {
        throw pluginNotFound(id);
    }
    return match;
}

function manifest(id) {
    return findActive(id).manifest;
}

function resolve(id) {
    return findActive(id).dir;
}

module.exports = {
    roots,
    list,
    manifest,
    resolve,
};
