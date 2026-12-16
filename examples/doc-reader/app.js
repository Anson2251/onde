"use strict";

// Doc Reader — a native Markdown documentation browser.
//
//   ./target/release/onde examples/doc-reader/app.js [docs-folder]
//
// The left tree lists Markdown documents under the current folder. Selecting a
// leaf runs remark in JavaScript, then hands HTML to the @onde/gui-iup htmlview
// widget (which wraps @onde/litehtml). Markdown parsing, stylesheets and
// sanitisation live here; the HTML renderer knows nothing about Markdown.

const path = require("node:path");
const { spawn } = require("node:child_process");
const { existsSync } = require("node:fs");
const { pathToFileURL } = require("node:url");
const gui = require("gui-iup");

const { h } = gui;
const { loadMarkdown } = require("./lib/markdown");
const { scanDirectory, readDocument, defaultDocument, indexNodes } = require("./lib/docs");
const { populateDocTree } = require("./lib/tree");

const DEFAULT_ROOT = path.resolve(__dirname, "../../docs");
const SMALL = "Helvetica, 11";
const MONO = "Menlo, 11";

function errorText(error) {
    return error && error.message ? error.message : String(error);
}

function countLines(text) {
    return text.length === 0 ? 0 : text.split("\n").length;
}

function fileCount(nodes) {
    return nodes.filter((node) => node.kind === "file").length;
}

async function createDocReader(options = {}) {
    const markdown = await loadMarkdown();
    const initialRoot = path.resolve(options.root || process.env.DOC_READER_ROOT || DEFAULT_ROOT);

    let app = null;
    let currentRoot = initialRoot;
    let selectedPath = "";
    let nodes = [];
    let nodeByPath = new Map();
    let treeIndex = { idByPath: new Map(), pathById: new Map() };
    let stopThemeWatch = null;
    const refs = { tree: null, htmlview: null };

    function prepareFolder(rootDir, preferredPath) {
        const folder = scanDirectory(rootDir);
        if (folder.error) return { ok: false, error: folder.error };
        if (folder.nodes.length === 0) {
            return {
                ok: false,
                error: `No Markdown files were found in ${folder.root}`,
            };
        }
        const map = indexNodes(folder.nodes);
        let file = preferredPath
            ? folder.nodes.find((node) => node.kind === "file" && node.path === preferredPath)
            : null;
        if (!file) file = defaultDocument(folder.nodes);
        if (!file) {
            return {
                ok: false,
                error: `No readable Markdown files were found in ${folder.root}`,
            };
        }
        try {
            return {
                ok: true,
                root: folder.root,
                label: folder.label,
                nodes: folder.nodes,
                nodeByPath: map,
                file,
                content: readDocument(file),
            };
        } catch (error) {
            return { ok: false, error: `Could not read ${file.path}: ${errorText(error)}` };
        }
    }

    function errorDocument(message) {
        return [
            "# No documents to show",
            "",
            message,
            "",
            "Use **Open Folder…** to choose a folder containing `.md` or `.markdown` files.",
        ].join("\n");
    }

    const initial = prepareFolder(initialRoot, "");
    const initialTheme = gui.theme.isDark ? "dark" : "light";
    currentRoot = initial.ok ? initial.root : initialRoot;
    if (initial.ok) {
        nodes = initial.nodes;
        nodeByPath = initial.nodeByPath;
        selectedPath = initial.file.path;
    }
    const initialSource = initial.ok ? initial.content : errorDocument(initial.error);
    const initialTitle = initial.ok ? initial.file.name : "Doc Reader";
    const initialHtml = markdown.markdownDocument(initialSource, { title: initialTitle });

    let model = {
        root: currentRoot,
        rootLabel: path.basename(currentRoot) || currentRoot,
        nodes,
        selectedPath,
        docTitle: initial.ok ? initial.file.name : "No documents",
        html: initialHtml,
        resetKey: `${currentRoot}\u0000${selectedPath}`,
        lineCount: initial.ok ? countLines(initial.content) : 0,
        theme: initialTheme,
        hasSelection: false,
        status: initial.ok ? "" : initial.error,
    };

    function send(message) {
        if (app) app.send(message);
    }

    function setStatus(text) {
        send({ type: "status", text });
    }

    function openInBrowser(url) {
        let command;
        let args;
        if (process.platform === "darwin") {
            command = "open";
            args = [url];
        } else if (process.platform === "win32") {
            command = "cmd.exe";
            args = ["/c", "start", "", url];
        } else {
            command = "xdg-open";
            args = [url];
        }
        try {
            const child = spawn(command, args, { stdio: "ignore", detached: true });
            child.on("error", (error) => {
                setStatus(`Could not open browser: ${errorText(error)}`);
            });
            child.unref();
            setStatus(`Opening in browser: ${url}`);
        } catch (error) {
            setStatus(`Could not open browser: ${errorText(error)}`);
        }
    }

    function syncTree() {
        if (!app || !refs.tree) return;
        const current = app.getModel();
        treeIndex = populateDocTree(refs.tree, current.nodes, {
            rootLabel: current.rootLabel,
            selectedPath: current.selectedPath,
        });
    }

    function updateTreeSelection(relativePath) {
        const nodeId = treeIndex.idByPath.get(relativePath);
        if (nodeId === undefined || !refs.tree) return;
        const parts = relativePath.split("/");
        parts.pop();
        let prefix = "";
        for (const part of parts) {
            prefix = prefix ? `${prefix}/${part}` : part;
            const branchId = treeIndex.idByPath.get(prefix);
            if (branchId === undefined) continue;
            try {
                refs.tree.setId("STATE", branchId, "EXPANDED");
            } catch {
                // Keep the existing expansion state if IUP refuses the change.
            }
        }
        try {
            refs.tree.set("VALUE", String(nodeId));
        } catch {
            // Selection is cosmetic when called after a rebuild.
        }
    }

    function openDocument(relativePath) {
        const node = nodeByPath.get(relativePath);
        if (!node || node.kind !== "file") {
            setStatus(`Not a document: ${relativePath}`);
            return false;
        }
        let content;
        try {
            content = readDocument(node);
        } catch (error) {
            setStatus(`Could not read ${node.path}: ${errorText(error)}`);
            return false;
        }
        let html;
        try {
            html = markdown.markdownDocument(content, { title: node.name });
        } catch (error) {
            setStatus(`Could not render ${node.path}: ${errorText(error)}`);
            return false;
        }
        selectedPath = node.path;
        send({
            type: "opened",
            path: node.path,
            title: node.name,
            html,
            resetKey: `${currentRoot}\u0000${node.path}`,
            lineCount: countLines(content),
            status: "",
        });
        updateTreeSelection(node.path);
        setTimeout(() => {
            try {
                if (refs.htmlview) refs.htmlview.focus();
            } catch {
                // Focus is optional.
            }
        }, 0);
        return true;
    }

    function selectTreePath(nodeId) {
        const relativePath = treeIndex.pathById.get(Number(nodeId));
        if (!relativePath) return;
        const node = nodeByPath.get(relativePath);
        if (node && node.kind === "file") openDocument(relativePath);
    }

    function applyFolder(loaded, message) {
        let html;
        try {
            html = markdown.markdownDocument(loaded.content, { title: loaded.file.name });
        } catch (error) {
            setStatus(`Could not render ${loaded.file.path}: ${errorText(error)}`);
            return;
        }
        currentRoot = loaded.root;
        nodes = loaded.nodes;
        nodeByPath = loaded.nodeByPath;
        selectedPath = loaded.file.path;
        send({
            type: "folder",
            root: loaded.root,
            rootLabel: loaded.label,
            nodes: loaded.nodes,
            selectedPath: loaded.file.path,
            docTitle: loaded.file.name,
            html,
            resetKey: `${loaded.root}\u0000${loaded.file.path}`,
            lineCount: countLines(loaded.content),
            status: message || "",
        });
        setTimeout(syncTree, 30);
    }

    function openFolder() {
        let chosen = "";
        try {
            const dialog = gui.fileDialog({
                type: "dir",
                title: "Open documentation folder",
                directory: currentRoot,
            });
            dialog.popup();
            const cancelled = dialog.get("STATUS") === "-1" || !dialog.value;
            if (!cancelled) chosen = dialog.value;
            dialog.destroy();
        } catch (error) {
            setStatus(`Folder dialog failed: ${errorText(error)}`);
            return;
        }
        if (!chosen) {
            setStatus("Open folder cancelled");
            return;
        }
        const loaded = prepareFolder(chosen, "");
        if (!loaded.ok) {
            setStatus(loaded.error);
            return;
        }
        applyFolder(loaded, `Opened ${loaded.label}`);
    }

    function reloadFolder() {
        const loaded = prepareFolder(currentRoot, selectedPath);
        if (!loaded.ok) {
            setStatus(loaded.error);
            return;
        }
        applyFolder(loaded, `Reloaded ${loaded.file.path}`);
    }

    function setTheme(theme) {
        if (theme !== "light" && theme !== "dark") return;
        try {
            gui.theme.appearance = theme;
        } catch (error) {
            // Leave the current appearance in place if it cannot be changed.
            setStatus(`Could not change theme: ${errorText(error)}`);
        }
    }

    function handleSelectionChange(hasSelection) {
        if (!app) return;
        if (app.getModel().hasSelection !== hasSelection) {
            app.send({ type: "selection", hasSelection });
        }
    }

    function handleCopy(text) {
        setStatus(`Copied ${text.length} character${text.length === 1 ? "" : "s"}`);
    }

    function copyFromView() {
        const view = refs.htmlview;
        if (!view) return;
        try {
            if (!view.copySelection()) setStatus("Nothing selected to copy");
        } catch (error) {
            setStatus(`Copy failed: ${errorText(error)}`);
        }
    }

    function selectAllInView() {
        const view = refs.htmlview;
        if (!view) return;
        try {
            setStatus(view.selectAll() ? "Selected all text" : "Nothing to select");
        } catch (error) {
            setStatus(`Select all failed: ${errorText(error)}`);
        }
    }

    function handleLink(url) {
        if (typeof url !== "string" || !url) return;
        if (url.startsWith("app://doc/")) {
            let target = url.slice("app://doc/".length);
            target = target.split("#")[0].split("?")[0];
            try {
                target = decodeURIComponent(target);
            } catch {
                // Keep the literal path if it is not valid percent encoding.
            }
            target = target.replace(/^\/+/, "");
            if (openDocument(target)) return;
            setStatus(`Missing document: ${target}`);
            return;
        }
        if (!/^[a-z][a-z0-9+.-]*:/i.test(url) && !url.startsWith("#")) {
            let relative = url.split("#")[0].split("?")[0];
            try {
                relative = decodeURIComponent(relative);
            } catch {
                // Keep the literal path.
            }
            const rootRelative = relative.startsWith("/");
            const target = rootRelative
                ? path.posix.normalize(relative.replace(/^\/+/, ""))
                : path.posix.normalize(path.posix.join(path.posix.dirname(selectedPath), relative));
            if (nodeByPath.has(target) && openDocument(target)) return;
            const absoluteTarget = rootRelative
                ? path.resolve(currentRoot, target)
                : path.resolve(currentRoot, path.posix.dirname(selectedPath), relative);
            if (existsSync(absoluteTarget)) {
                openInBrowser(pathToFileURL(absoluteTarget).href);
                return;
            }
        }
        if (/^[a-z][a-z0-9+.-]*:/i.test(url) && !url.startsWith("app:")) {
            openInBrowser(url);
            return;
        }
        setStatus(`Link: ${url}`);
    }

    function update(current, message) {
        switch (message.type) {
            case "folder":
                return {
                    ...current,
                    root: message.root,
                    rootLabel: message.rootLabel,
                    nodes: message.nodes,
                    selectedPath: message.selectedPath,
                    docTitle: message.docTitle,
                    html: message.html,
                    resetKey: message.resetKey,
                    lineCount: message.lineCount,
                    hasSelection: false,
                    status: message.status,
                };
            case "opened":
                return {
                    ...current,
                    selectedPath: message.path,
                    docTitle: message.title,
                    html: message.html,
                    resetKey: message.resetKey,
                    lineCount: message.lineCount,
                    hasSelection: false,
                    status: message.status,
                };
            case "theme":
                return {
                    ...current,
                    theme: message.theme,
                    hasSelection: false,
                    status: message.status,
                };
            case "selection":
                return { ...current, hasSelection: message.hasSelection };
            case "status":
                return { ...current, status: message.text };
            default:
                return current;
        }
    }

    function view(current) {
        const themeButton = (label, value) =>
            h.surface(label, {
                key: `theme-${value}`,
                name: `theme-${value}`,
                onClick: () => setTheme(value),
                style: {
                    background:
                        current.theme === value ? "var(--sys-accent)" : "var(--sys-hover-bg)",
                    color:
                        current.theme === value ? "var(--sys-accent-fg)" : "var(--sys-surface-fg)",
                    border: "1px solid var(--sys-border)",
                    borderRadius: "9999px",
                    padding: "4px 10px",
                    fontSize: "11px",
                    cursor: "pointer",
                },
            });
        const status =
            current.status && current.status.length > 64
                ? `${current.status.slice(0, 63)}…`
                : current.status;
        const pathLabel = current.selectedPath
            ? `${current.selectedPath} · ${current.lineCount} lines`
            : "";
        const editMenu = h.menu([
            h.submenu(
                "Edit",
                h.menu([
                    h.item("Copy\tCtrl+C", {
                        active: Boolean(current.hasSelection),
                        onClick: copyFromView,
                    }),
                    h.item("Select All\tCtrl+A", { onClick: selectAllInView }),
                ]),
            ),
        ]);
        return h.dialog(
            {
                title: `Doc Reader — ${current.docTitle || "documentation"}`,
                size: "960x680",
                minSize: "720x500",
                margin: "8x8",
                menu: editMenu,
            },
            [
                h.vbox({ gap: 6, expand: "yes" }, [
                    h.hbox({ gap: 6, expand: "horizontal" }, [
                        h.label("Doc Reader", { font: "Helvetica, Bold 18" }),
                        h.label(status || "", {
                            font: SMALL,
                            expand: "horizontal",
                            tip: current.status || undefined,
                        }),
                        h.button("Open Folder…", { onClick: openFolder, size: "104x26" }),
                        h.button("Reload", { onClick: reloadFolder, size: "66x26" }),
                        themeButton("Light", "light"),
                        themeButton("Dark", "dark"),
                    ]),
                    h.split(
                        { orientation: "vertical", value: 280, expand: "yes" },
                        h.vbox({ expand: "yes", minSize: "220x", gap: 4 }, [
                            h.hbox({ gap: 6, expand: "horizontal", size: "x28" }, [
                                h.label("Documents", {
                                    font: "Helvetica, Bold 12",
                                    size: "x28",
                                }),
                                h.fill(),
                                h.label(`${fileCount(current.nodes)} files`, {
                                    font: SMALL,
                                    size: "x28",
                                }),
                            ]),
                            h.tree({
                                key: "doc-tree",
                                ref: (element) => {
                                    refs.tree = element;
                                },
                                addExpanded: false,
                                showRename: false,
                                expand: "yes",
                                onSelect: (event) => {
                                    if (event && event.selected) selectTreePath(event.nodeId);
                                },
                                onExecuteLeaf: (event) => selectTreePath(event.nodeId),
                            }),
                        ]),
                        h.vbox({ expand: "yes", gap: 4 }, [
                            h.hbox({ gap: 6, expand: "horizontal", size: "x26" }, [
                                h.label(current.docTitle || "Select a document", {
                                    font: "Helvetica, Bold 15",
                                    expand: "horizontal",
                                }),
                                h.label(pathLabel, { font: MONO }),
                            ]),
                            h.htmlview({
                                key: "reader-htmlview",
                                ref: (element) => {
                                    refs.htmlview = element;
                                },
                                resetKey: current.resetKey,
                                html: current.html,
                                expand: "yes",
                                size: "x380",
                                canFocus: true,
                                onLink: handleLink,
                                onSelectionChange: handleSelectionChange,
                                onCopy: handleCopy,
                            }),
                        ]),
                    ),
                ]),
            ],
        );
    }

    app = gui.app({
        show: options.show !== false,
        quitOnLastWindow: true,
        handleSignals: true,
        init: () => model,
        update,
        view,
        onClose: () => {
            if (stopThemeWatch) stopThemeWatch();
            return true;
        },
    });

    stopThemeWatch = gui.theme.onChange(() => {
        if (!app) return;
        const theme = gui.theme.isDark ? "dark" : "light";
        app.send({ type: "theme", theme, status: `Theme: ${theme}` });
    });

    if (options.show === false) {
        try {
            app.mount.root.map();
        } catch {
            // Headless callers can still inspect the model and controller state.
        }
    }

    setTimeout(() => {
        syncTree();
        try {
            if (refs.htmlview) refs.htmlview.focus();
        } catch {
            // Keyboard focus is optional.
        }
    }, 30);

    return {
        app,
        refs,
        openDocument,
        get treeIndex() {
            return treeIndex;
        },
    };
}

async function main() {
    const root = process.argv[2];
    const controller = await createDocReader({ root });
    controller.app.done.then((code) => process.exit(code));
}

if (require.main === module) {
    main().catch((error) => {
        console.error(error && error.stack ? error.stack : String(error));
        process.exit(1);
    });
}

module.exports = { createDocReader };
