"use strict";

// Markdown -> complete HTML documents for the native reader. This is ordinary
// application code using the standard unified / remark / rehype packages.

let loading = null;

function moduleValue(mod) {
    return mod && mod.default ? mod.default : mod;
}

async function initialize() {
    const [unifiedMod, parseMod, gfmMod, rehypeMod, rawMod, sanitizeMod, stringifyMod] =
        await Promise.all([
            import("unified"),
            import("remark-parse"),
            import("remark-gfm"),
            import("remark-rehype"),
            import("rehype-raw"),
            import("rehype-sanitize"),
            import("rehype-stringify"),
        ]);
    const unified = unifiedMod.unified || moduleValue(unifiedMod);
    const remarkParse = moduleValue(parseMod);
    const remarkGfm = moduleValue(gfmMod);
    const remarkRehype = moduleValue(rehypeMod);
    const rehypeRaw = moduleValue(rawMod);
    const rehypeSanitize = moduleValue(sanitizeMod);
    const rehypeStringify = moduleValue(stringifyMod);
    const defaultSchema = sanitizeMod.defaultSchema;

    const extraTags = ["br", "datatype", "sub", "sup", "kbd", "mark"];
    const tagNames = Array.from(new Set([...(defaultSchema.tagNames || []), ...extraTags]));
    const attributes = { ...defaultSchema.attributes };
    const ensureAttr = (tag, name) => {
        const existing = attributes[tag] || [];
        if (!existing.includes(name)) attributes[tag] = [...existing, name];
    };
    for (const tag of ["th", "td"]) ensureAttr(tag, ["align", "colspan", "rowspan"]);
    ensureAttr("code", ["className", /^language-./]);
    ensureAttr("input", ["type", "checked", "disabled"]);
    ensureAttr("a", ["href", "title", "target", "rel"]);
    const protocols = {
        ...defaultSchema.protocols,
        href: Array.from(new Set([...(defaultSchema.protocols?.href || []), "app"])),
    };
    const schema = { ...defaultSchema, tagNames, attributes, protocols };

    const processor = unified()
        .use(remarkParse)
        .use(remarkGfm)
        .use(remarkRehype, { allowDangerousHtml: true })
        .use(rehypeRaw)
        .use(rehypeSanitize, schema)
        .use(rehypeStringify);

    function markdownToHtml(markdown) {
        if (typeof markdown !== "string") {
            throw new TypeError("markdownToHtml(markdown) expects a string");
        }
        return String(processor.processSync(markdown));
    }

    function escapeHtml(value) {
        return String(value)
            .replace(/&/g, "&amp;")
            .replace(/</g, "&lt;")
            .replace(/>/g, "&gt;")
            .replace(/"/g, "&quot;");
    }

    function documentCss() {
        return `
datatype { color: var(--sys-accent); font-size: 0.92em; }
`;
    }

    function markdownDocument(markdown, options = {}) {
        if (typeof markdown !== "string") {
            throw new TypeError("markdownDocument(markdown) expects a string");
        }
        if (options === null || typeof options !== "object" || Array.isArray(options)) {
            throw new TypeError("markdownDocument options must be an object");
        }
        if (options.title !== undefined && typeof options.title !== "string") {
            throw new TypeError("options.title must be a string");
        }
        const title =
            options.title === undefined ? "" : `<title>${escapeHtml(options.title)}</title>`;
        return `<!doctype html>
<html>
<head>
<meta charset="utf-8">
${title}
<style>${documentCss()}</style>
</head>
<body>
${markdownToHtml(markdown)}
</body>
</html>`;
    }

    return { markdownToHtml, markdownDocument };
}

function loadMarkdown() {
    if (!loading) loading = initialize();
    return loading;
}

module.exports = { loadMarkdown };
