import { defineCollection } from "astro:content";
import { docsSchema } from "@astrojs/starlight/schema";
import { readFileSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const siteRoot = path.resolve(here, "..");
const repoRoot = path.resolve(siteRoot, "..");
const docsRoot = path.join(repoRoot, "docs");

const packageJson = JSON.parse(readFileSync(path.join(siteRoot, "package.json"), "utf8")) as {
    repository?: { url?: string };
};
const repoUrl = (process.env.REPO_URL || packageJson.repository?.url || "")
    .replace(/^git\+/, "")
    .replace(/\.git$/, "")
    .replace(/\/+$/, "");
if (!repoUrl) {
    throw new Error("docs loader: set REPO_URL or repository.url in site/package.json");
}

interface Heading {
    raw: string;
    start: number;
    end: number;
}

function splitFrontmatter(text: string): {
    data: Record<string, string>;
    content: string;
} {
    if (!text.startsWith("---\n")) return { data: {}, content: text };
    const end = text.indexOf("\n---", 4);
    if (end === -1) return { data: {}, content: text };
    const block = text.slice(4, end);
    const data: Record<string, string> = {};
    for (const line of block.split("\n")) {
        const match = /^([A-Za-z][\w-]*):\s*(.*)$/.exec(line);
        if (!match) continue;
        data[match[1]] = match[2].replace(/^["']|["']$/g, "").trim();
    }
    return { data, content: text.slice(end + 4).replace(/^\r?\n/, "") };
}

function firstHeading(text: string): Heading | null {
    const match = /^#\s+(.+?)\s*$/m.exec(text);
    if (!match) return null;
    return { raw: match[1], start: match.index, end: match.index + match[0].length };
}

function stripInline(text: string): string {
    return text
        .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
        .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
        .replace(/`([^`]*)`/g, "$1")
        .replace(/\*\*([^*]+)\*\*/g, "$1")
        .replace(/\*([^*]+)\*/g, "$1")
        .replace(/__([^_]+)__/g, "$1")
        .replace(/_([^_]+)_/g, "$1")
        .replace(/<[^>]+>/g, "")
        .replace(/\s+/g, " ")
        .trim();
}

function firstParagraph(text: string): string {
    for (const block of text.split(/\n\s*\n/)) {
        const value = block.trim();
        if (!value) continue;
        if (/^(#|>|[-*+]\s|\d+\.\s|\||```|~~~|<|---)/.test(value)) continue;
        const paragraph = stripInline(value);
        if (paragraph) return paragraph;
    }
    return "";
}

function truncate(text: string, limit: number): string {
    if (text.length <= limit) return text;
    const cut = text.slice(0, limit);
    const space = cut.lastIndexOf(" ");
    return `${cut.slice(0, space > limit / 2 ? space : limit).replace(/[.,;:!?]$/, "")}...`;
}

function removeHeading(text: string, heading: Heading | null): string {
    if (!heading) return text;
    const before = text.slice(0, heading.start);
    let after = text.slice(heading.end).replace(/^\r?\n/, "");
    if (!before.trim()) after = after.replace(/^\s*\n/, "");
    return `${before}${after}`;
}

function docsId(relativePath: string): string {
    const withoutExtension = relativePath.replace(/\.(md|mdx)$/i, "");
    const directory = path.posix.dirname(withoutExtension);
    if (path.posix.basename(withoutExtension) === "README") {
        return directory === "." ? "index" : `${directory}/index`;
    }
    return withoutExtension;
}

function toPosix(value: string): string {
    return value.split(path.sep).join("/");
}

async function* walk(directory: string): AsyncGenerator<string> {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
        if (entry.name.startsWith(".") || entry.name.startsWith("_")) continue;
        const full = path.join(directory, entry.name);
        if (entry.isDirectory()) {
            yield* walk(full);
        } else if (entry.isFile() && /\.(md|mdx)$/i.test(entry.name)) {
            yield full;
        }
    }
}

export const collections = {
    docs: defineCollection({
        loader: {
            name: "onde-docs",
            load: async (context) => {
                const { store, parseData, renderMarkdown, generateDigest, watcher } = context;
                const files: string[] = [];
                for await (const file of walk(docsRoot)) files.push(file);
                files.sort();

                const untitled: string[] = [];
                for (const file of files) {
                    const relativeToDocs = toPosix(path.relative(docsRoot, file));
                    try {
                        const raw = await readFile(file, "utf8");
                        const { data: frontmatter, content } = splitFrontmatter(raw);
                        const heading = firstHeading(content);
                        const title =
                            frontmatter.title || (heading ? stripInline(heading.raw) : "");
                        if (!title) {
                            untitled.push(relativeToDocs);
                            continue;
                        }

                        const body = removeHeading(content, heading);
                        const description =
                            frontmatter.description ||
                            truncate(firstParagraph(body), 160);
                        const id = `docs/${docsId(relativeToDocs)}`;
                        const filePath = path.posix.join("src/content/docs", relativeToDocs);
                        const editUrl = `${repoUrl}/edit/main/docs/${relativeToDocs}`;

                        const data: Record<string, unknown> = { title, editUrl };
                        if (description) data.description = description;
                        // A directory README is that section's catalogue. Autogenerated
                        // groups list it first as "Overview".
                        if (path.posix.basename(relativeToDocs).toLowerCase() === "readme.md") {
                            data.sidebar = { label: "Overview", order: -1 };
                        }

                        const parsed = await parseData({ id, data, filePath });
                        const rendered = await renderMarkdown(body, {
                            fileURL: pathToFileURL(file),
                        });
                        store.set({
                            id,
                            data: parsed,
                            body,
                            filePath,
                            digest: generateDigest(raw),
                            rendered,
                        });
                        watcher?.add(file);
                    } catch (error) {
                        const message = error instanceof Error ? error.message : String(error);
                        throw new Error(`docs loader: ${relativeToDocs}: ${message}`);
                    }
                }

                if (untitled.length) {
                    throw new Error(
                        `docs loader: pages without a title (add a level-one heading):\n${untitled
                            .map((file) => `  docs/${file}`)
                            .join("\n")}`,
                    );
                }
            },
        },
        schema: docsSchema(),
    }),
};
