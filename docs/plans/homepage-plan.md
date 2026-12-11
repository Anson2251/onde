# Homepage and docs site: implementation plan (Astro + Starlight)

This is the working contract for the public site: the landing page at `/`, the documentation
under `/docs/`, and the build that reads `docs/` in place. It covers the visual system, the
page structure, the content pipeline, and the checks that keep the site working after it ships.

Status: **approved (2026-12-10).** No site code has been written. The design below was settled in
review; this document is the record and the implementation plan.

Sources: [README.md](../../README.md) for the measured figures and performance numbers,
[docs/README.md](../README.md) for the documentation tree, and the Astro and Starlight package
sources for the loader and theme constraints. Where this document and the implementation
disagree later, update both together.

---

## 1. What ships

| Area | Deliverable |
| --- | --- |
| Landing page | Sections 00 through 07, footer, two themes, one inverted measurement band |
| Documentation | All files under `docs/` rendered under `/docs/`, read in place, no copies |
| Navigation | Sidebar for Guides, Reference, Specifications, and four contributor READMEs |
| Content pipeline | Title derivation, heading removal, description generation, link rewriting |
| Code | Monochrome proofreader notation in docs and on the homepage |
| Assets | Wordmark, wave, favicon, static Open Graph image |
| Deployment | GitHub Pages workflow, site CI job, post-build link check |
| Checks | Build, links, axe, Lighthouse, screenshots at three widths in both themes |

The site is static. JavaScript runs only for the theme toggle, the mobile menu, copy buttons, and
Pagefind search.

## 2. Who it is for

People who ship CLIs, build steps, config loaders, and plugin hosts, and who are considering a
JavaScript runtime they can embed or compile into a single executable. They already know Node.
They care about startup time, binary size, permission boundaries, and how much of Node's surface
they can keep using. They will check the source and the benchmarks before they trust a claim.

The page answers five questions in order:

1. What is onde and what does it run?
2. How big is it, and how fast does it start?
3. How do I run it, embed it, or ship it as one file?
4. What are the permission boundaries and the extension modules?
5. Where does it stop being a good fit?

Everything after that belongs in the docs. The page should not require the docs to make sense,
and the docs should not be copied onto the page.

## 3. Voice

The writing is plain and specific. It sounds like a maintainer explaining the runtime to another
engineer, not like a product page.

Rules:

- Write `onde` in lowercase in prose. Keep `onde:ffi` and `node:sqlite` in code formatting.
- Use sentence case for headings.
- Give every number a unit. Give measured numbers a date and a machine, and link to the method.
- Prefer `is`, `has`, and `runs` over `serves as`, `stands as`, and `represents`.
- State a limit with the same care as a benefit. Section 06 is built around the HTTP tail and the
  pure JavaScript numbers.
- No exclamation marks, no superlatives, no `blazing fast`, no `seamless`, no `effortless`.
- No em dashes or en dashes in new copy. Use a comma, a period, or parentheses.
- Use straight quotes in code and prose.
- Do not write a one-line paragraph that repeats the section above it.
- Avoid the `not X, but Y` construction. State the positive claim.

The existing README and docs keep their own voice. This rule applies to the new site copy.

## 4. Visual system

The site uses two colors and one emphasis device. Everything else comes from type, rules, and
space.

### 4.1 Color

Two tokens, swapped for dark mode:

| token | light | dark |
| --- | --- | --- |
| `--paper` | `#F4F1EA` | `#000000` |
| `--ink` | `#000000` | `#F4F1EA` |

Rules and muted text are mixed from those two tokens with `color-mix()`:

- `--rule`: `ink` at 15% on `paper`.
- `--muted`: `ink` at 62% on `paper`.
- `--ink-soft`: `ink` at 78% on `paper`.

Contrast is 19.5:1 for ink on paper in both directions. Muted text stays at about 5:1 or better at
the sizes it is used.

Inversion is the only emphasis device. A subtree marked `data-invert` swaps `--paper` and `--ink`
for its contents, so the same rule gives black on paper in light mode and paper on black in dark
mode. Use it in four places:

1. Inline `<mark>` on one phrase in the hero. Square, 0.18em side padding, no radius.
2. The primary button and the active navigation item.
3. The measurement band under the hero, the only large inverted block on the page.
4. The selected text and the focus treatment where a filled block helps. Links keep a 1px
   underline instead; it thickens to 2px on hover.

No other color appears on the page. Code uses the same two tokens (see 4.4). One optional
exception is reserved for a later decision: a single rare syntax hue. It is not part of v1.

### 4.2 Type

Two families, both OFL-1.1 and self-hosted with Fontsource:

- Instrument Sans Variable for display and body text.
- IBM Plex Mono for labels, metadata, code, and all data numerals.

| role | size | line height | tracking |
| --- | --- | --- | --- |
| wordmark | `clamp(4.5rem, 13vw, 11.5rem)` | 0.84 | -0.05em |
| h1 | `clamp(2.25rem, 4.2vw, 3.5rem)` | 1.04 | -0.035em |
| h2 | `clamp(1.75rem, 2.6vw, 2.5rem)` | 1.08 | -0.02em |
| lead | `clamp(1.125rem, 1.5vw, 1.375rem)` | 1.5 | 0 |
| body | 1.0625rem (17px) | 1.65 | 0 |
| mono label | 0.75rem, uppercase | 1.4 | +0.12em |
| mono data | 0.9375rem | 1.5 | 0 |

Weights: 400 for body, 560 for display and headings, 600 for bold emphasis. IBM Plex Mono uses
400 and 600, with the true italic at 400. The font has a designed italic, which the code notation
depends on.

IBM Plex Mono has no ligatures: the font contains no `liga`, `calt`, or `dlig` features and no
ligature glyphs. Set `font-variant-ligatures: none` as a guard for fallback fonts. Enable the
`zero` feature in code only, so zeros are slashed.

### 4.3 Grid and motion

- 12 columns, 24px gutters, 1280px maximum, outer margin `clamp(20px, 5vw, 64px)`.
- 8px spacing scale. Section rhythm 96px to 144px.
- Body measure 62 to 68 characters.
- Zero border radius everywhere. No shadows. Hairlines are 1px. The only thicker rules are the
  2px top rule on the limits note and the 2px focus outline.
- Breakpoints at 480, 768, 1024, and 1280.
- Hover and state transitions run 120ms to 200ms with `cubic-bezier(.2,.6,.2,1)`.
- One entrance animation: the hero wave draws its stroke once over 900ms. It does not loop.
  `prefers-reduced-motion: reduce` renders it complete and static, and disables the transitions.

### 4.4 Code notation

Code is monochrome. Token categories are marked with weight, slant, and one underline style:

| token | device |
| --- | --- |
| keywords | bold mono |
| strings and templates | italic mono |
| comments | muted (62%) italic mono |
| punctuation and operators | muted (62%) mono |
| function and method names | solid 1px underline, 2px offset |
| plain identifiers and numbers | ink mono, 400 |

The underline has one style everywhere. It marks prose links and function names, nothing else.
There are no boxes around tokens, no dashed underlines, and no inline-code borders. Inline code
is Plex Mono at 0.92em with the same ink color. A code block keeps a 1px frame and a mono header;
that frame is the container, not a token.

The optional line highlight uses inversion. It is available in docs code blocks but not required.

A small notation legend with four rows (bold, italic, muted, underline) sits after the first code
block on the homepage and in the docs quick start. It is a single strip with a 1px top rule.

## 5. Page structure

The homepage has a fixed sequence. Every section is a numbered manual section, and the numbers
are part of the visual rhythm.

### Navigation

Wordmark and wave mark on the left. Links: Docs, Reference, GitHub. Theme toggle on the right.
The bar is sticky, uses the paper background, and has a 1px bottom rule. The active link is an
inverted block. There is no blur and no shadow.

### 5.1 Section 00, hero

Content:

- Mono kicker: `A NODE-COMPATIBLE RUNTIME` on one line, `QUICKJS + RUST` on the next.
- Wordmark: `onde`, at display size.
- H1: `Run the JavaScript around your tool.`
- Sub: `onde runs CLIs, build steps, config, and plugin layers with Node's module system and core modules. The full binary is 7.8 MB and starts in 5.3 ms on an M3 MacBook Air.`
- Primary action: `Read the docs`, linking to `/docs/`.
- Secondary action: `GitHub`, linking to the repository.
- A copyable JavaScript snippet:
  ```js
  const { Database } = require("node:sqlite");

  const db = new Database(":memory:");
  db.exec("CREATE TABLE t(v)");
  db.prepare("INSERT INTO t VALUES (?)").run("hello");
  console.log(db.prepare("SELECT v FROM t").get().v); // hello
  ```
- The measurement band, with four entries:
  - `FULL BUILD` / `7.8 MB`
  - `MINIMAL BUILD` / `3.7 MB`
  - `COLD START` / `5.3 ms`
  - `HELLO SERVER RSS` / `9.3 MB`
- A mono note under the band: `Release build, macOS arm64, M3 MacBook Air. Sizes and cold start measured 2026-12-10; RSS measured 2026-11-24. Methods and the Node and Bun comparison are in the README.`
- The wave trace, drawn once, starting under the wordmark and running to the right edge of the
  container. Five small tick marks sit on the trace, with an `t` label at the end.

The hero is a 7/5 split on wide screens: text and actions on the left, snippet on the right. The
measurement band spans the full width below both columns. Below 900px the hero becomes one column
and the band becomes a 2x2 grid.

The figures above are the current measurements. The README's footprint and performance tables
still carry the earlier numbers; WP6 refreshes them, and `figures.ts` takes whatever the README
settles on.

### 5.2 Section 01, Node where it matters

Heading: `Node, where it matters.`

Deck: `The module system, core modules, and globals your tool already uses. The compatibility reference lists what is covered and where onde differs on purpose.`

Body: a hairlined index of module names in mono: `assert`, `buffer`, `child_process`, `crypto`,
`dns`, `events`, `fs`, `http`, `https`, `module`, `net`, `os`, `path`, `process`, `sqlite`,
`stream`, `string_decoder`, `timers`, `tls`, `url`, `util`, `worker_threads`, `zlib`. Add a short
paragraph: `require`, `import`, `node_modules`, `exports` maps, conditional exports, and ESM with
top-level await all work. Link to the compatibility matrix.

### 5.3 Section 02, three ways in

Heading: `Three ways in.`

Deck: `Run a script, embed the runtime in a host process, or produce a standalone executable.`

Three columns, each with a mono label, a short paragraph, a one-line command, and a docs link:

- `RUN`: `Run a script with the CLI. --permission starts from deny-all, so a plugin gets only the files, hosts, programs, and variables you name.`
  Command: `onde --permission --allow-fs-read=./data plugin.js`
  Link: permissions guide.
- `EMBED`: `Link libonde into a C or C++ host. onde_main_payload runs a compiled payload inside your process. The host owns argv, startup, and the surrounding process.`
  Command: `cc host.c libonde-<tuple>.a -o host`
  (the full link line also names the cell's system libraries; the guide has it)
  Link: standalone builds guide.
- `SHIP`: `Build one executable with ondec. The app runs without the SDK, the sources, or node_modules.`
  Command: `ondec build src/main.js --sdk "$ONDE_SDK" -o app`
  Link: standalone builds guide.

### 5.4 Section 03, small by construction

Heading: `Small by construction.`

Deck: `The release profile favors size. Each feature is measured one at a time, so the number next to a module is what that module adds to the baseline.`

Content: the feature ladder as a table with mono numbers.

| build | modules | added size |
| --- | --- | --- |
| baseline | core only | 3.7 MB |
| + `node-zlib` | zlib | +106 KB |
| + `node-crypto` | crypto | +127 KB |
| + `node-net` | net, http, dns | +220 KB |
| + `node-tls` | tls, https | +1.4 MB |
| + `node-sqlite` | SQLite 3.53.2 | +2.1 MB |
| + `ffi` | onde:ffi | +170 KB |
| + `repl` | interactive REPL | +48 KB |
| + `zstd` | onde:zstd | +536 KB |
| full | all of the above | 7.8 MB |

Add a pair of horizontal bars at the same scale: onde at 7.8 MB in ink, Node at 77 MB in outline.
Label both with mono numbers. The Node bar is 10 times longer, so the figure carries the point
without a second sentence.

Footnote: `Feature costs measured 2026-11-25 on an M3 MacBook Air, macOS arm64, release profile with thin LTO. ./test/features/size.sh re-measures the ladder on the machine it runs on.`

### 5.5 Section 04, governed by default

Heading: `Governed by default.`

Deck: `Permissions are opt-in. --permission starts from deny-all and opens one capability at a time.`

Content: a short transcript showing a denial:

```text
$ onde --permission plugin.js
Error: fs.read is denied for '/etc/passwd' by <command line>
```

Paragraph: `The error is an ordinary Error with code "ERR_ACCESS_DENIED", the capability, the resource, and the rule that denied it. A policy file cannot be widened by a wrapper appending flags.`

The nine capabilities as a mono list: `fs.read`, `fs.write`, `net.connect`, `net.listen`,
`net.resolve`, `child.spawn`, `worker.spawn`, `env.read`, `ffi.load`. Link to the permissions
guide and the permissions spec.

### 5.6 Section 05, beyond Node

Heading: `Beyond Node.`

Deck: `These modules have no Node equivalent. They are compiled in or installed as packages, and each has a reference page.`

A ledger with six rows. Name in mono, one line of description, link to the reference page:

- `onde:ffi`: `Call C libraries through dlopen and libffi. Declared or inferred signatures, structs, and callbacks.`
- `onde:plugin`: `Load native plugin packages from node_modules. Each package carries a target-specific dylib.`
- `@onde/gui-iup`: `Native desktop windows from JavaScript, with 50 IUP widgets, a 2D canvas, and a CSS subset.`
- `onde:loop`: `Let a native library drive its own event source from the runtime loop.`
- `onde:zstd`: `Zstandard compression for payloads and plugin archives.`
- `onde:lz4`: `LZ4 compression for payloads and the stdlib bytecode format.`

### 5.7 Section 06, where it ends

Heading: `Where it ends.`

Deck: `One isolate per process sets a ceiling. The HTTP numbers show where it lands.`

Paragraph: `Every connection queues behind one thread. On 100 keep-alive connections onde serves 12.1k requests per second against Node's 30.8k, or 39%. The p50 is 1.5 ms against 3.2 ms, but the p99 is 22.3 ms against 6.4 ms. Pure JavaScript is slower too: fib(30) takes 56.6 ms against 6.0 ms.`

Paragraph: `That fits a CLI, a build step, or a plugin host. It does not fit a busy HTTP server, where Node is the better choice.`

The section sits in a square note with a 1px border and a 2px top rule. Link to the performance
section of the README and the benchmark harness.

### 5.8 Section 07, read next

Heading: `Read next.`

Deck: `Start with the guides. The reference and the specifications answer the detailed questions.`

Four square cards, each inverting on hover:

- `Guides`: `Build onde, run a script, set up a policy, and produce a standalone app.`
- `Reference`: `The node:* compatibility matrix and the onde:* module reference.`
- `Specifications`: `The normative contracts for the runtime, permissions, FFI, plugins, SQLite, and the GUI.`
- `Contributor docs`: `Internals, ADRs, plans, and research notes. Each directory has a README.` Four small links: Internals, ADRs, Plans, Research.

### 5.9 Footer

Wordmark, license line, GitHub link, and a colophon:

`MPL-2.0 for the runtime, MIT for the reusable crates. Set in Instrument Sans and IBM Plex Mono. Measurements from 2026-12-10.`

The license line links to the repository's licensing section. The colophon is set in mono at label
size.

## 6. Components

| component | notes |
| --- | --- |
| `SiteHeader` | Sticky. Wordmark, three links, theme toggle. Active item inverted. 1px bottom rule. |
| `Wordmark` | Instrument Sans 560, lowercase, tracking -0.05em. Optional small wave mark. |
| `WaveTrace` | Inline SVG, 1px, `vector-effect: non-scaling-stroke`. Draws once. Static under reduced motion. |
| `Hero` | 7/5 split above 900px, one column below. |
| `MeasurementBand` | Full-bleed inversion. Four stats, then two columns below 768px, one below 480px. |
| `SectionHeader` | Mono `§NN`, heading, deck, 1px rule. |
| `CodeCard` | Mono filename header, copy button, framed code body. No radius. |
| `NotationLegend` | Four rows, 1px top rule. |
| `SpecTable` | 1px rules, mono numerals, bold row labels. No fills or zebra stripes. |
| `Ledger` | Name, description, link. 1px row rules. |
| `LimitsNote` | 1px border, 2px top rule, generous padding. |
| `DocsCard` | Square, 1px border, hover inverts. |
| `SiteFooter` | Wordmark, license, GitHub, colophon. |
| `ThemeToggle` | Square, 1px border. Uses the same storage key and `data-theme` attribute as Starlight. |
| `CopyButton` | Square, mono label, inverts on hover, announces success in a live region. |

States:

- Hover on navigation, buttons, and cards: full inversion. Text stays legible in both themes.
- Focus: 2px `--ink` outline at 2px offset. On an inverted element, the outline uses the color
  that contrasts with the page behind it.
- Active navigation: inverted block, no underline.
- Disabled: 45% ink.
- Links: ink text, 1px underline, 2px on hover. The underline color is the text color, so links
  never rely on color alone.

## 7. Astro and Starlight

### 7.1 Repository layout

```
site/
  astro.config.mjs
  package.json
  src/
    content.config.ts
    layouts/Landing.astro
    pages/index.astro
    pages/404.astro
    components/
    styles/tokens.css
    styles/fonts.css
    styles/notation.css
    styles/docs.css
    data/figures.ts
    theme/code-light.ts
    theme/code-dark.ts
    plugins/rewrite-links.mjs
  public/
    favicon.svg
    apple-touch-icon.png
    og.png
```

The site is a pnpm package with its own lockfile. It does not change the Rust workspace or the
tuckbox package. Pin exact versions in `site/package.json`; Astro 7.5 and Starlight 0.43 were the
current releases on 2026-12-10.

### 7.2 Content loader

The docs stay at `docs/` and are read in place. Starlight's own `docsLoader()` reads only
`src/content/docs`, so the site defines the `docs` collection with a custom loader built on
Astro's content layer.

The loader does five things for each file under `docs/`:

1. Skip files whose name starts with `_`.
2. Derive `title` from the first level-one heading. Strip inline Markdown from the label
   (backticks, links, emphasis) so the sidebar shows plain text.
3. Remove that leading heading from the body. Starlight renders the title from frontmatter, so
   leaving the body heading in place would produce two `h1` elements. Do this whether the title
   came from the heading or from frontmatter.
4. Derive `description` from the first paragraph after the heading, trimmed to a sentence and
   around 160 characters. Use it for the meta description and for link previews.
5. Prefix every ID with `docs/`, so the routes are `/docs/guides/permissions/` and each
   directory index is `/docs/<dir>/`. Map every `README.md` to its directory's `index`, so
   `docs/README.md` becomes `docs/index` and `docs/adr/README.md` becomes `docs/adr/index`.
   Set `editUrl` to the GitHub edit URL for the source file.

The custom loader must supply the fields Starlight's `docsSchema()` requires. Every current file
has a level-one heading and no frontmatter, so the title derivation covers the whole tree. If a
file later adds frontmatter, the frontmatter title wins and the heading is still removed from the
body.

If the content loader API causes trouble, the fallback is a prebuild step that copies `docs/` into
`src/content/docs/` with synthesized frontmatter and the heading removed. The rest of the design
does not change. The copy is generated and gitignored.

### 7.3 Sidebar

Starlight's sidebar has four groups:

- Guides, autogenerated from the `docs/guides/` IDs.
- Reference, autogenerated from the `docs/reference/` IDs.
- Specifications, autogenerated from the `docs/spec/` IDs.
- Contributor docs, a group with four entries that link to the `internals`, `adr`, `plans`, and
  `research` READMEs. Each README is a normal docs page and lists its own pages. This keeps the
  sidebar short while every page stays reachable through the README, search, and links from
  other pages.

The docs index, `docs/index`, is the landing page of the docs group and the target of the
homepage's primary action.

### 7.4 Links

The docs tree contains 642 links to `.md` files at the time of writing, 10 of which point outside
`docs/`, plus 84 links to source files (`.rs`, `.js`, `.c`, `.toml`, `.sh`, `.yml`, `.ts`). The
105 URLs that start with `http` or a fragment are left alone.

One remark plugin rewrites the rest, using the source file's directory to resolve relative paths:

- A `.md` file inside `docs/` becomes a docs route: `/docs/<id>/`, with the site base prefix and
  a trailing slash. Keep the anchor. `docs/README.md` becomes `/docs/`.
- A `.md` file outside `docs/`, or any non-Markdown source file, becomes a GitHub URL:
  `<repo>/blob/main/<path>`. Keep `#L` line anchors. Directory links use `/tree/main/<path>`.
- External URLs, `mailto:` links, and fragment-only links are not touched.
- Links inside code fences are never touched.

The GitHub repository URL comes from `site/package.json` (`repository`) or the `REPO_URL`
environment variable. It is not written into components. The build fails if neither is present
and the docs contain source links.

A post-build checker crawls the generated HTML, resolves every internal `href` against `dist/`,
and fails with the page and target for each missing route. External URLs are not checked in v1.

### 7.5 Code highlighting

Starlight renders code blocks with Expressive Code, which uses Shiki themes. The notation maps to
Shiki's token `fontStyle` and color fields:

- keywords: bold (`fontStyle: 2`)
- strings: italic (`fontStyle: 1`)
- comments: italic, muted color
- punctuation: muted color
- functions: underline (`fontStyle: 4`)
- everything else: ink

Two custom themes are generated from one helper so light and dark stay in sync. All token colors
resolve to the two ink tokens; the only color values are ink and the two muted mixes. The
Expressive Code frame is 1px, square, with a paper background and no shadow. Inline code uses the
same mono face and no background.

The homepage code cards are hand-authored Astro components with the same token classes, so they
do not depend on a runtime highlighter.

### 7.6 Fonts and figures

Fontsource packages provide the woff2 files. Import only the latin subset. Preload Instrument
Sans Variable and IBM Plex Mono 400. The italic and 600 weights load on demand. Fallback stacks:
`ui-sans-serif, system-ui, sans-serif` and `ui-monospace, SFMono-Regular, Menlo, monospace`.

`src/data/figures.ts` holds the numbers used in the hero band, section 03, and section 06, with
the measured date and a link to the source section in the README. The homepage imports it. No
number is written twice in the markup.

### 7.7 Deployment

No domain is written into the source. The build reads two optional environment variables:

- `SITE_ORIGIN`: the origin used for canonical URLs, Open Graph URLs, and the sitemap. When it is
  absent, those absolute tags are omitted and the site builds with relative links.
- `BASE_PATH`: the path the site is served from. Defaults to `/`.

Internal links go through `withBase()`, which prefixes `import.meta.env.BASE_URL`. The GitHub
Pages workflow derives `BASE_PATH` from the repository name for a project site and sets
`SITE_ORIGIN` from the Pages URL. A custom domain sets both variables in the workflow. Nothing in
the source needs to change when the domain does.

The Pages workflow builds `site/`, uploads the artifact, and deploys on pushes to `main`. The
site works at any origin and path because every internal link is relative to the configured base.

### 7.8 Failure handling

- A docs file with no level-one heading fails the build with its path. The loader lists every
  offender before exiting.
- An internal link that does not resolve fails the post-build link checker with the source page
  and the target.
- A missing `REPO_URL` and a missing `repository` field together fail the build only if the docs
  contain source-file links. The error names the file that triggered it.
- Unknown routes use `404.astro`, which has the same type and a link back to the docs.
- If `SITE_ORIGIN` is absent, canonical and Open Graph URL tags are omitted. The site does not
  guess a domain.

## 8. Work packages

The order is fixed at the package level: WP1, then WP2 and WP3 in parallel, then WP4, then WP5,
then WP6. Each package ends with a check that runs on a clean checkout.

The versions below were current on 2026-12-10. Pin them exactly in `site/package.json`:
Astro 7.5.0, Starlight 0.43.2, Fontsource Instrument Sans 5.3.1, Fontsource IBM Plex Mono 5.3.2,
`@astrojs/check`, and TypeScript for `astro check`. No other runtime dependency is needed. The
link checker is a small Node script.

### WP1, scaffold, tokens, and the base layout

Files:

```text
site/package.json
site/pnpm-lock.yaml
site/tsconfig.json
site/.gitignore
site/astro.config.mjs
site/src/styles/tokens.css
site/src/styles/fonts.css
site/src/layouts/Landing.astro
site/src/pages/index.astro
site/src/components/Wordmark.astro
site/src/components/WaveTrace.astro
site/src/components/ThemeToggle.astro
site/src/components/SiteHeader.astro
site/src/components/SiteFooter.astro
site/src/content/docs/index.md        (temporary, removed in WP2)
```

Tasks:

1. Create the package and install the pinned versions.
2. Configure Starlight with the site title, description, and no hardcoded origin. Read
   `SITE_ORIGIN` and `BASE_PATH` from the environment. Set `trailingSlash: 'always'`.
3. Add `tokens.css` and `fonts.css`, the Instrument Sans and IBM Plex Mono imports, and the
   fallback stacks. Preload the two Latin files.
4. Build the landing layout, header, footer, wordmark, wave, and theme toggle. The toggle writes
   `starlight-theme` and sets `data-theme` on `<html>`, the same names Starlight uses.
5. Add a temporary docs page at `src/content/docs/index.md` so Starlight can build before the
   custom loader exists.
6. Add `scripts` for `dev`, `build`, `preview`, `check`, and `links`.

Exit criteria:

- `pnpm install`, `pnpm check`, and `pnpm build` pass.
- The placeholder page renders in both themes, and the theme choice survives a reload.
- `BASE_PATH=/onde/ pnpm build` produces links under `/onde/`.
- The two fonts load from the local package, with no request to a font CDN.

### WP2, docs content and links

Files:

```text
site/src/content.config.ts
site/src/lib/docs.mjs
site/src/plugins/rewrite-links.mjs
site/scripts/check-links.mjs
```

Tasks:

1. Spike the custom loader on three files: a top-level README, a nested guide, and a file with
   relative links. Confirm that `renderMarkdown` and the loader context work as expected in
   Astro 7.5.
2. Implement the loader from section 7.2. Every `README.md` maps to an `index` in its directory, including the top-level one. The ID prefix is `docs/`. The title comes from the first heading,
   and that heading is removed from the body.
3. Implement the link rewrite from section 7.4. Prefer a remark plugin with the source path from
   the vfile. If the vfile does not carry the path, rewrite in the loader before rendering and
   record that choice here.
4. Write the post-build checker. It walks `dist/`, reads each HTML file, resolves internal `href`
   values, and exits non-zero with the page and target for every miss.
5. Remove the temporary `src/content/docs/index.md` from WP1.

Exit criteria:

- Every file under `docs/` renders under `/docs/`.
- `/docs/` shows the docs README. `/docs/adr/`, `/docs/plans/`, `/docs/research/`, and
  `/docs/internals/` show their directory READMEs.
- The checker reports zero unresolved internal links.
- Five spot-checked pages have no duplicate `h1` and keep their descriptions under 160
  characters.
- Links to `crates/`, `js/`, and `examples/` point at GitHub, not at missing site routes.

### WP3, docs shell

Files:

```text
site/astro.config.mjs                 (sidebar and code theme config)
site/src/styles/docs.css
site/src/styles/notation.css
site/src/theme/code-light.ts
site/src/theme/code-dark.ts
site/src/lib/code-theme.ts
```

Tasks:

1. Map Starlight's color, font, and spacing variables to the two tokens. Zero the radius on the
   search box, callouts, pagination, tabs, and code frames.
2. Define the four sidebar groups from section 7.3. The contributor group links to the four
   directory indexes.
3. Style the Pagefind search modal and the table of contents with the same tokens.
4. Build the two Shiki themes from one helper. Map keywords to bold, strings to italic, comments
   to muted italic, punctuation to muted, functions to underline, and everything else to ink.
   Set the Expressive Code frame to 1px, square, paper, and no shadow.
5. Add the notation legend to the docs quick start.

Exit criteria:

- A guide page and a reference page match the visual spec in both themes.
- A code sample shows all five token devices without any color outside the two tokens.
- Search returns results and the modal is square and monochrome.
- Edit links point at the GitHub source for the current file.

### WP4, homepage

Files:

```text
site/src/pages/index.astro
site/src/data/figures.ts
site/src/components/Hero.astro
site/src/components/MeasurementBand.astro
site/src/components/SectionHeader.astro
site/src/components/CodeCard.astro
site/src/components/NotationLegend.astro
site/src/components/SpecTable.astro
site/src/components/Ledger.astro
site/src/components/LimitsNote.astro
site/src/components/DocsCard.astro
site/src/components/Button.astro
```

Tasks:

1. Put every number and its measured date in `figures.ts`. Link each value to the source section
   in the README. Keep the 7.8 MB current value unless the README refresh in WP6 settles on a
   different measurement.
2. Build sections 00 through 07 from the copy deck. Keep the copy in the page or a content file,
   not in component props scattered across files.
3. Implement the 7/5 hero split, the 2x2 measurement band below 768px, and the one-column layout
   below 900px.
4. Implement hover, focus, active, and disabled states. The primary button and the active nav item
   use inversion. Links use the single underline.
5. Wire the wave to draw once and respect `prefers-reduced-motion`.

Exit criteria:

- The page matches the copy deck and the component states.
- Screenshots at 375, 768, and 1440 pixels in both themes match the visual spec.
- The page has no horizontal scroll at 320px.
- Keyboard order matches the visual order, and focus is visible on every control.

### WP5, assets and 404

Files:

```text
site/public/favicon.svg
site/public/apple-touch-icon.png
site/public/og.png
site/public/og.svg                     (source for the PNG)
site/src/pages/404.astro
```

Tasks:

1. Draw the favicon as a square paper tile with a 1px ink wave. Export the 180px touch icon from
   the same artwork.
2. Draw the 1200x630 Open Graph image with the wordmark, the thesis line, and one measurement
   line. Commit the PNG; the SVG source stays beside it.
3. Build the 404 page with the same header, type, and a link back to the docs.
4. Confirm the homepage and the docs share the theme key. Navigating between them must keep the
   chosen theme.

Exit criteria:

- The favicon and touch icon load in both themes.
- The Open Graph image is 1200x630 and under 300 KB.
- The 404 page is reachable and links home and to `/docs/`.
- A theme change on the homepage is still in effect on a docs page and after a reload.

### WP6, CI and deploy

Files:

```text
.github/workflows/site.yml
README.md                             (footprint refresh, if the 7.8 MB figure is kept)
docs/plans/homepage-plan.md           (status update when the site ships)
```

Tasks:

1. Add a workflow that runs on pull requests and pushes to `main`: Node 26, pnpm, install with a
   frozen lockfile, `astro check`, build, and the link checker.
2. Add the Pages deploy job for `main`. Use `actions/configure-pages`, upload the artifact, and
   deploy. Take `SITE_ORIGIN` and `BASE_PATH` from the Pages action outputs so no domain is
   written into the repository.
3. Refresh the README's opening line, footprint table, cold start, HTTP, and fib(30) figures
   to the values in sections 5.1 and 5.7, or re-measure and set `figures.ts` to the value the
   README keeps. The two sources must agree before launch.
4. Run the full verification from section 10 once, and record the results in this plan.

Exit criteria:

- The site workflow passes on a clean checkout.
- The deploy from `main` succeeds and serves the homepage and docs at the Pages URL.
- A build with `BASE_PATH=/onde/` passes the link checker.
- The README and `figures.ts` show the same footprint, cold start, HTTP, and fib(30) figures.

### Dependencies and risks

- The Astro content loader API is the first risk. Spike it in WP2 before building the rest of the
  content pipeline. The fallback is a generated `src/content/docs/` copy with synthesized
  frontmatter.
- The remark plugin needs the source path to resolve relative links. If the vfile does not carry
  it, do the rewrite in the loader and note the change here.
- Starlight's sidebar works from collection IDs. Confirm the `docs/` prefix and the directory
  index mapping with a two-page build before configuring the full sidebar.
- The theme key is `starlight-theme` and the attribute is `data-theme` in Starlight 0.43.2. Recheck
  both after a Starlight upgrade.
- Expressive Code accepts custom Shiki theme objects. Test one code block before writing both
  themes.
- Pagefind runs after the build. Check search with `pnpm preview`; the dev server does not run Pagefind.
- The docs link counts will change as the docs grow. The checker is the authority; the numbers in
  section 7.4 are a snapshot.
- The 7.6 MB and 7.8 MB numbers need one decision. `figures.ts` is the single source on the site;
  the README is the source in the repository. WP6 reconciles them.
- Without `SITE_ORIGIN`, canonical and Open Graph URLs are omitted. That is deliberate, not a
  broken build.

### Progress

WP4 landed on 2026-12-10. The homepage now runs from the oversized wordmark and wave through the
SQLite card and notation legend, the inverted measurement band, and sections 01 through 07: the
module index, the three entry points, the feature ladder and install bars, the permissions
transcript and nine capabilities, the extension ledger, the limits note, and the four docs cards.
`figures.ts` holds the latest numbers and source links; the contributor links in section 07 sit on
one line. Verified in Chrome in light and dark at 1470 and narrow widths, with no horizontal
overflow. The default build checks 4,898 internal links and the `BASE_PATH` build 4,984, both clean.

A review pass on 2026-12-10 thickened the mono labels and data weights, moved the feature table
beside the section copy, sorted it by footprint, added the Bun bar, and filled the Node bar to full
scale. The install sizes were remeasured from the extracted official Node 26.14.0 and Bun 1.3.10
tarballs: 223 MB and 59 MB. The README's footprint and feature tables were updated to match.

A second pass aligned the split sections: the section index sits above the grid, the heading starts
at the row top, and the right-hand table centers only when it is shorter than the left copy. The
docs pagination hover keeps every child on the inverted surface, so the description no longer
disappears on the paper hover state.

A third pass gave the permissions section the same split alignment, removed the C ABI embedding
entry point from section 02 because the C ABI does not give the host and kernel full control, and
added allocation-heavy transforms, native addons, hard sandboxing, and standalone policy flags to
"Where it ends".

A fourth pass added a section 06 FFI with an inline `dlopen` example and moved Performance and
Docs to sections 07 and 08. The hero wave is now a transparent canvas that repaints on resize,
theme, and font load. The emphasis blocks use a black hatch with thin white lines, a solid white
border, and solid white type: the primary and secondary buttons, the measurement band, the active
docs link, the docs cards, and the pagination.

The hatch settled as a base64 SVG pattern with a 3.5px line and a 0.5px gap, swapped between light and dark tiles. Shaded text is full paper with a 1px ink halo; there is no opacity. The install bars use the same hatch. The wave has nine tick marks and no `t` label.

WP3 landed on 2026-12-10. The docs sidebar is Overview, Guides, Reference (Compatibility, API
Reference, GUI, and onde modules), Specifications, and Contributor docs with the four READMEs. The
docs shell uses the two tokens, a 68ch measure, square search and dialogs, an inverted active
sidebar link, mono group labels and table of contents, and plain mono inline code. The two Shiki
themes render bold keywords, italic strings, underlined function names, and muted comments and
punctuation; the code frames have no window controls and use a 1px rule. Verified in Chrome in both
themes on the FFI guide, the docs index, and the compatibility page; the search dialog is square and
paper. The default build checks 4,876 internal links and the `BASE_PATH` build 4,962, both clean.
The `ebnf` fence in `docs/spec/gui-surface.md` is now `text`.

WP2 landed on 2026-12-10. The custom loader reads `docs/` in place, takes each title from the first
heading, removes that heading from the body, takes the description from the first paragraph, maps
every `README.md` to its directory index, and sets the GitHub edit URL. All 86 docs pages render
under `/docs/` with exactly one `h1`. The remark plugin rewrites in-docs Markdown links to routes
and source links to GitHub, line anchors included. The checker resolves 9,100 internal links with
no misses; the `BASE_PATH=/onde/` build resolves 9,186 with no misses. The autogenerated sidebar
is temporary; WP3 replaces it.

WP5 landed on 2026-12-10. The favicon, the 180px touch icon, the 1200x630 Open Graph image, the
404 page, and the shared `starlight-theme` key are in the tree. The theme moves from the homepage
to a Starlight page and back in both directions, and it survives a reload. A test build with
`BASE_PATH=/onde/` and `SITE_ORIGIN` set produced the expected absolute URLs for the canonical and
Open Graph tags, and the 404 page omits the canonical and carries `noindex`.

The `site/` scaffold is in place: the package, Astro and Starlight config, tokens, fonts, header,
footer. CI, deploy, and the README figure refresh are WP6.

## 9. Scope and non-goals

v1 includes:

- The homepage with sections 00 through 07 and the footer.
- Every file under `docs/` rendered, with the sidebar linking to four contributor READMEs instead
  of every page in those directories.
- The two-tone system, the code notation, light and dark themes, the fonts, the favicon, and the
  static Open Graph image.
- The link rewriter and the post-build checker.
- A Pages deploy workflow and a site CI job.

v1 does not include:

- A published install command. Version 0.1.0a1 has not shipped. The hero uses `Read the docs` and
  `GitHub`. When the alpha ships, add an `install` field to the figures data and swap the primary
  action; no layout change is needed.
- A blog, changelog, comments, analytics, internationalization, a playground, or generated API
  reference.
- Dynamic Open Graph images. The static image is enough for v1.
- Custom search UI. Pagefind's interface gets the monochrome skin, not a rebuild.
- A custom docs version switcher.

## 10. Verification

Build and content:

- `pnpm install --frozen-lockfile`, `pnpm astro check`, `pnpm build` pass.
- Every file under `docs/` renders, and `/docs/` shows the docs README.
- The post-build link checker reports zero unresolved internal links.
- Every docs title comes from the first heading or frontmatter, and no page renders two `h1`
  elements.

Visual:

- Screenshots at 375, 768, and 1440 pixels in both themes.
- No border radius and no box shadow appear in the rendered pages.
- The measurement band inverts correctly in both themes.
- The wave is static under `prefers-reduced-motion: reduce`.
- The page has no horizontal scroll at 320px.

Accessibility:

- Keyboard order matches the visual order, and focus is visible on every interactive element.
- Links are underlined without relying on color.
- Contrast passes WCAG AA for body text, muted text, and the inverted band in both themes.
- Axe reports no serious or critical issues on the homepage and on two docs pages.

Performance:

- Lighthouse mobile scores at least 95 for performance, accessibility, best practices, and SEO.
- No layout shift from font loading.
- JavaScript is limited to the theme toggle, the mobile menu, copy buttons, and Pagefind.
- The hero has no image. The wordmark is text and the wave is inline SVG.

## 11. Open items

- The `install` action waits for 0.1.0a1. Add it to `figures.ts` and replace the primary action
  when the release exists.
- The origin and base path come from the deploy workflow. A custom domain needs no source change,
  only the two environment variables.
- The README still carries the earlier footprint and performance numbers. WP6 refreshes them
  together with `figures.ts`.
- Contributor docs are reachable through their four READMEs in v1. If those READMEs become hard to
  scan, split the sidebar groups later.
- The rare syntax accent is not part of v1. The notation works without it.
