import { defineConfig } from "astro/config";
import starlight from "@astrojs/starlight";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { unified } from "@astrojs/markdown-remark";
import rewriteLinks from "./src/plugins/rewrite-links.mjs";
import codeLight from "./src/theme/code-light.ts";
import codeDark from "./src/theme/code-dark.ts";

const packageJson = JSON.parse(
    readFileSync(new URL("./package.json", import.meta.url), "utf8"),
);
const repository = packageJson.repository.url.replace(/^git\+/, "").replace(/\.git$/, "");

// No site origin is written here. The deploy workflow supplies these two values, and the build
// stays usable without them (relative links, no canonical URLs).
const siteOrigin = process.env.SITE_ORIGIN || undefined;
const basePath = process.env.BASE_PATH || "/";
const docsPath = "/docs/";

const siteRoot = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(siteRoot, "..");
const docsRoot = path.join(repoRoot, "docs");

export default defineConfig({
    ...(siteOrigin ? { site: siteOrigin } : {}),
    base: basePath,
    trailingSlash: "always",
    markdown: {
        processor: unified({
            remarkPlugins: [
                [rewriteLinks, { docsRoot, repoRoot, repoUrl: repository, base: basePath }],
            ],
        }),
    },
    integrations: [
        starlight({
            title: "onde",
            description:
                "A Node-compatible JavaScript runtime: QuickJS as the engine, Rust as the host.",
            disable404Route: true,
            customCss: [
                "./src/styles/tokens.css",
                "./src/styles/fonts.css",
                "./src/styles/docs.css",
            ],
            expressiveCode: {
                themes: [codeLight, codeDark],
                styleOverrides: {
                    borderRadius: "0px",
                    borderWidth: "1px",
                    codeFontFamily: "var(--font-mono)",
                    codeFontSize: "0.875rem",
                    uiFontFamily: "var(--font-sans)",
                    frames: {
                        editorBackground: "var(--paper)",
                        terminalBackground: "var(--paper)",
                        editorActiveTabBackground: "var(--paper)",
                        editorActiveTabForeground: "var(--ink)",
                        terminalTitlebarDotsOpacity: "0",
                        terminalTitlebarBackground: "var(--paper)",
                        terminalTitlebarForeground: "var(--ink)",
                        inlineButtonForeground: "var(--ink)",
                        frameBoxShadowCssValue: "none",
                    },
                },
            },
            sidebar: [
                { label: "Overview", link: docsPath },
                { label: "Guides", items: [{ autogenerate: { directory: "guides" } }] },
                {
                    label: "Reference",
                    items: [
                        { label: "Compatibility", link: "/docs/reference/compat/" },
                        { label: "API Reference", link: "/docs/reference/" },
                        {
                            label: "GUI",
                            items: [{ autogenerate: { directory: "reference/gui" } }],
                        },
                        {
                            label: "onde modules",
                            items: [{ autogenerate: { directory: "reference/onde" } }],
                        },
                    ],
                },
                { label: "Specifications", items: [{ autogenerate: { directory: "spec" } }] },
                {
                    label: "Contributor docs",
                    items: [
                        { label: "Internals", link: "/docs/internals/" },
                        { label: "ADRs", link: "/docs/adr/" },
                        { label: "Plans", link: "/docs/plans/" },
                        { label: "Research", link: "/docs/research/" },
                    ],
                },
            ],
            social: [{ icon: "github", label: "GitHub", href: repository }],
        }),
    ],
});
