# `docs/` — Documentation & Sync Guide

`docs/` is the authoritative contract for `onde`. Start from [docs/README.md](README.md).

## Layout

| Path | Audience & Purpose |
| --- | --- |
| `guides/` | User tutorials and workflows (`gui`, `ffi`, `permissions`, `standalone-build`, `tuckbox`) |
| `reference/` | API references: `compat.md`, `onde/` extension modules, `gui/` widget & theme docs |
| `spec/` | Normative RFC-2119 contracts (**MUST**, **MUST NOT**, **SHOULD**, **MAY**) |
| `internals/` | Contributor architecture, boot sequence, engine patch, test harnesses |
| `adr/` | Architecture Decision Records (`0001`–`0019`) |
| `plans/` | Completed, active, and draft milestone/feature workplans |
| `research/` | Background notes, benchmarks, surveys, API captures |
| `roadmap.md` | Milestones, exit criteria, sequencing, non-goals |

## Keep Docs Up to Date with the Actual Codebase (Required)

LLMs working in this repo **must** treat documentation maintenance as part of every change:

1. **Update docs alongside code:** Whenever you change CLI flags, Cargo features, `node:*` or
   `onde:*` modules, host primitives, permission rules, plugin ABIs, standalone binary formats,
   build scripts, or test suites, update the corresponding doc(s) in the **same change**.
2. **Verify against source, never assume:** Before editing or citing a doc, check the actual code,
   `Cargo.toml`, `vendor/rquickjs-sys/quickjs/quickjs.h`, `crates/ln-runtime/src/modules.rs`, or
   script output. If you spot stale facts (wrong versions, moved paths, old counts, superseded
   plans), fix them or explicitly flag them — do not propagate stale text into new code or docs.
3. **Track divergences honestly:** Any deliberate difference from Node.js belongs in
   [reference/compat.md](reference/compat.md) with a divergence ID and a matching test note.
4. **Keep specs and ADRs accurate:**
   - Specs in `spec/` describe what is **actually implemented**, not aspirational designs.
   - Do not silently rewrite the rationale of an accepted ADR; if a decision changes, note the
     amendment/supersession or add a new ADR and update `adr/README.md`.
5. **Update indexes:** When adding, renaming, or deleting a doc, update `docs/README.md` and the
   section's `README.md` (and `site/astro.config.mjs` if sidebar structure changes).
6. **Check root `README.md` & directory `AGENTS.md` files:** If high-level architecture, crate
   lists, feature costs, or commands change, update root `README.md` and affected `AGENTS.md` files.

### Quick Code → Doc Map

- Runtime core, loop, ops, modules → `spec/runtime-core.md`, `internals/architecture.md`, `internals/internals.md`
- `node:*` stdlib / divergences → `reference/compat.md`, `js/README.md`
- `onde:*` modules → `reference/onde/<name>.md`, `spec/ffi.md` (for `onde:ffi`)
- Permissions → `spec/permissions.md`, `guides/permissions.md`
- Standalone build / `ondec` / SDK → `spec/standalone-build.md`, `guides/standalone-build.md`
- Plugins & `tuckbox` → `spec/plugins.md`, `guides/tuckbox.md`
- `@onde/gui-iup` / `@onde/litehtml` → `spec/gui-plugin.md`, `spec/gui-surface.md`, `spec/litehtml.md`, `reference/gui/`, `guides/gui.md`
- `node:sqlite` / REPL → `spec/sqlite.md`, `spec/repl.md`
- QuickJS patch / pin → `internals/engine-patch.md`, `vendor/README.md`

## Authoring Rules (Starlight Compatibility)

`site/src/content.config.ts` loads `docs/**/*.md` directly into the Astro + Starlight site:

- Every `.md` file under `docs/` **must** have a level-one `# Title` heading (or `title:`
  frontmatter), or the site build fails.
- Use relative Markdown links so both GitHub and `site/src/plugins/rewrite-links.mjs` resolve them.
- Verify links after structural edits with `cd site && pnpm build && pnpm links`.
- Note: `site/src/content.config.ts` currently only skips filenames starting with `.` or `_`, so
  `docs/AGENTS.md` will be picked up by the loader unless filtered there.
