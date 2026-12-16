"use strict";

// Filesystem helpers: scan a docs folder into a sorted, flat pre-order node
// list for the tree, and read the selected Markdown file.

const fs = require("node:fs");
const path = require("node:path");

const DOC_EXTENSION = /\.(md|markdown)$/i;
const SKIPPED_DIRECTORIES = new Set(["node_modules", "target", "dist"]);

function stripInlineMarkdown(value) {
    return value
        .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
        .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
        .replace(/`([^`]*)`/g, "$1")
        .replace(/\*\*([^*]+)\*\*/g, "$1")
        .replace(/\*([^*]+)\*/g, "$1")
        .replace(/~~([^~]+)~~/g, "$1")
        .replace(/_([^_]+)_/g, "$1")
        .trim();
}

function titleForFile(absolutePath, filename) {
    try {
        const text = fs.readFileSync(absolutePath, "utf8");
        const match = /^#\s+(.+?)\s*#*\s*$/m.exec(text);
        if (match) {
            const title = stripInlineMarkdown(match[1]);
            if (title) return title;
        }
    } catch {
        // Fall back to the filename if a document is unreadable right now.
    }
    return filename.replace(/\.(md|markdown)$/i, "");
}

function scanDirectory(rootDir) {
    const root = path.resolve(rootDir);
    const nodes = [];

    function walk(directory, relativeDir, parentPath) {
        let entries;
        try {
            entries = fs.readdirSync(directory, { withFileTypes: true });
        } catch {
            return [];
        }

        const directories = entries
            .filter(
                (entry) =>
                    entry.isDirectory() &&
                    !entry.name.startsWith(".") &&
                    !SKIPPED_DIRECTORIES.has(entry.name),
            )
            .sort((a, b) => a.name.localeCompare(b.name));
        const files = entries
            .filter((entry) => entry.isFile() && DOC_EXTENSION.test(entry.name))
            .sort((a, b) => a.name.localeCompare(b.name));

        const local = [];
        for (const entry of directories) {
            const relative = relativeDir ? `${relativeDir}/${entry.name}` : entry.name;
            const absolute = path.join(directory, entry.name);
            const start = local.length;
            local.push({
                path: relative,
                name: entry.name,
                kind: "directory",
                parentPath,
            });
            local.push(...walk(absolute, relative, relative));
            if (local.length === start + 1) local.pop();
        }
        for (const entry of files) {
            const relative = relativeDir ? `${relativeDir}/${entry.name}` : entry.name;
            const absolute = path.join(directory, entry.name);
            local.push({
                path: relative,
                name: titleForFile(absolute, entry.name),
                kind: "file",
                parentPath,
                filePath: absolute,
            });
        }
        return local;
    }

    try {
        nodes.push(...walk(root, "", ""));
        return { root, label: path.basename(root) || root, nodes };
    } catch (error) {
        return {
            root,
            label: path.basename(root) || root,
            nodes: [],
            error: error && error.message ? error.message : String(error),
        };
    }
}

function readDocument(node) {
    return fs.readFileSync(node.filePath, "utf8");
}

function defaultDocument(nodes) {
    return (
        nodes.find((node) => node.kind === "file" && node.path === "README.md") ||
        nodes.find((node) => node.kind === "file" && node.path === "index.md") ||
        nodes.find((node) => node.kind === "file") ||
        null
    );
}

function indexNodes(nodes) {
    return new Map(nodes.map((node) => [node.path, node]));
}

module.exports = { scanDirectory, readDocument, defaultDocument, indexNodes };
