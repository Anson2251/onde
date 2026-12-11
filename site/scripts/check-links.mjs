import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

const root = path.resolve(process.argv[2] || "dist");
const rawBase = process.env.BASE_PATH || "/";
const base = rawBase === "/" ? "/" : `/${rawBase.replace(/^\/+|\/+$/g, "")}/`;

function walk(directory) {
    const files = [];
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
        const full = path.join(directory, entry.name);
        if (entry.isDirectory()) files.push(...walk(full));
        else if (entry.isFile()) files.push(full);
    }
    return files;
}

function decodeHtml(value) {
    return value
        .replace(/&amp;/g, "&")
        .replace(/&quot;/g, '"')
        .replace(/&#39;/g, "'")
        .replace(/&lt;/g, "<")
        .replace(/&gt;/g, ">");
}

function decodeUrl(value) {
    try {
        return decodeURIComponent(value);
    } catch {
        return value;
    }
}

const pages = walk(root).filter((file) => file.endsWith(".html"));
const broken = [];
let checked = 0;

for (const page of pages) {
    const html = readFileSync(page, "utf8");
    for (const match of html.matchAll(/\b(?:href|src)="([^"]*)"/g)) {
        const raw = decodeHtml(match[1]);
        if (!raw || raw.startsWith("#") || /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(raw)) continue;

        const clean = raw.split("#")[0].split("?")[0];
        if (!clean) continue;

        let target;
        if (clean.startsWith("/")) {
            if (base !== "/" && !clean.startsWith(base)) {
                broken.push({ page, url: raw, target: `outside base ${base}` });
                continue;
            }
            const relative = clean.slice(base.length).replace(/^\//, "");
            target = path.join(root, relative);
        } else {
            target = path.resolve(path.dirname(page), clean);
        }

        target = decodeUrl(target);
        const candidates =
            clean.endsWith("/") || !path.extname(target)
                ? [path.join(target, "index.html"), `${target}.html`]
                : [target];

        checked += 1;
        const found = candidates.some(
            (candidate) => existsSync(candidate) && statSync(candidate).isFile(),
        );
        if (!found) {
            broken.push({ page, url: raw, target: candidates[0] });
        }
    }
}

if (broken.length) {
    for (const link of broken) {
        console.error(
            `${path.relative(root, link.page)}: ${link.url} -> ${path.relative(root, link.target)}`,
        );
    }
    console.error(`\n${broken.length} broken internal link(s); ${checked} checked.`);
    process.exit(1);
}

console.log(`${checked} internal link(s) checked across ${pages.length} page(s); none broken.`);
