import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const EXTERNAL = /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i;

function normalizeBase(base) {
    return base === "/" ? "/" : `/${base.replace(/^\/+|\/+$/g, "")}/`;
}

function toPosix(value) {
    return value.split(path.sep).join("/");
}

function sourcePath(file) {
    const value = file?.path;
    if (!value) return null;
    if (value instanceof URL) return fileURLToPath(value);
    const text = String(value);
    if (text.startsWith("file:")) return fileURLToPath(new URL(text));
    return text;
}

// `guides/permissions.md` -> `guides/permissions`; `guides/README.md` -> `guides/index`;
// `README.md` -> `index`.
function docsId(relativePath) {
    const withoutExtension = relativePath.replace(/\.(md|mdx)$/i, "");
    const directory = path.posix.dirname(withoutExtension);
    if (path.posix.basename(withoutExtension) === "README") {
        return directory === "." ? "index" : `${directory}/index`;
    }
    return withoutExtension;
}

function docsRoute(id, base) {
    if (id === "index") return `${base}docs/`;
    if (id.endsWith("/index")) return `${base}docs/${id.slice(0, -"/index".length)}/`;
    return `${base}docs/${id}/`;
}

function encodeRepoPath(relativePath) {
    return relativePath.split("/").map(encodeURIComponent).join("/");
}

/**
 * Rewrites documentation links for the site.
 *
 * A `.md` link inside `docs/` points at a docs route. A link to a source file, or to a Markdown
 * file outside `docs/`, points at the GitHub repository. External URLs, fragment-only links and
 * root-absolute links are left alone. The plugin runs before code blocks are rendered, so it only
 * sees real link nodes.
 */
export default function rewriteLinks(options) {
    const docsRoot = path.resolve(options.docsRoot);
    const repoRoot = path.resolve(options.repoRoot);
    const repoUrl = options.repoUrl.replace(/\/+$/, "");
    const base = normalizeBase(options.base || "/");

    return (tree, file) => {
        const source = sourcePath(file);
        if (!source) return;

        const rewrite = (url) => {
            if (!url || url.startsWith("#") || url.startsWith("/") || EXTERNAL.test(url)) {
                return url;
            }

            const hashIndex = url.indexOf("#");
            const hash = hashIndex >= 0 ? url.slice(hashIndex) : "";
            const beforeHash = hashIndex >= 0 ? url.slice(0, hashIndex) : url;
            const queryIndex = beforeHash.indexOf("?");
            const query = queryIndex >= 0 ? beforeHash.slice(queryIndex) : "";
            const target = queryIndex >= 0 ? beforeHash.slice(0, queryIndex) : beforeHash;
            if (!target) return url;

            let decoded;
            try {
                decoded = decodeURIComponent(target);
            } catch {
                return url;
            }

            const resolved = path.resolve(path.dirname(source), decoded);
            const relativeToDocs = path.relative(docsRoot, resolved);
            const insideDocs =
                relativeToDocs !== "" &&
                !relativeToDocs.startsWith("..") &&
                !path.isAbsolute(relativeToDocs);

            if (insideDocs) {
                if (!/\.(md|mdx)$/i.test(relativeToDocs)) return url;
                const id = docsId(toPosix(relativeToDocs));
                return `${docsRoute(id, base)}${query}${hash}`;
            }

            if (fs.existsSync(resolved)) {
                const relativeToRepo = toPosix(path.relative(repoRoot, resolved));
                if (!relativeToRepo || relativeToRepo.startsWith("..")) return url;
                const isDirectory = fs.statSync(resolved).isDirectory();
                const kind = isDirectory ? "tree" : "blob";
                return `${repoUrl}/${kind}/main/${encodeRepoPath(relativeToRepo)}${hash}`;
            }

            return url;
        };

        const visit = (node) => {
            if ((node.type === "link" || node.type === "definition") && typeof node.url === "string") {
                node.url = rewrite(node.url);
            }
            if (Array.isArray(node.children)) {
                for (const child of node.children) visit(child);
            }
        };

        visit(tree);
    };
}
