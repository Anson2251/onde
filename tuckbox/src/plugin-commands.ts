/**
 * `tuckbox plugin <subcommand>` implementations (ADR-0012 amended, local `.tar.zst` workflow).
 */

import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { delimiter, isAbsolute, join, relative, resolve, sep } from "node:path";

import type { PluginLockEntry, SdkTarget } from "./types";
import {
  emptyPluginLock,
  emptyPluginSet,
  PLUGIN_LOCK_FILE,
  PLUGIN_SET_FILE,
  readPluginLock,
  readPluginSet,
  writePluginLock,
  writePluginSet,
} from "./lib/plugin-lock";
import {
  detectHostTarget,
  detectOndeVersion,
  PluginError,
  SDK_TARGETS,
} from "./lib/plugin-manifest";
import {
  installPluginArchive,
  packPlugin,
  prunePluginStore,
  removeManagedPlugin,
  resolveSafePluginDir,
  sha256Hex,
  verifyPluginEntry,
} from "./lib/plugin-store";

export interface PluginCommandContext {
  dir: string;
  verbose: boolean;
  out: (line: string) => void;
  err: (line: string) => void;
  hostTarget?: SdkTarget;
  runtimeVersion?: string | null;
  ignoreEngines?: boolean;
}

interface OndePluginRecord {
  id: string;
  dir: string;
  active: boolean;
  usable: boolean;
  reason: string | null;
  builtin: boolean;
  manifest: { version?: string; target?: string } | null;
}

/** Feature-detect `onde:plugin` (lands in WP3) without failing under Node or pre-WP3 builds. */
function tryOndePluginList(): OndePluginRecord[] | null {
  const isOnde =
    typeof (globalThis as { __ln_host?: unknown }).__ln_host === "object" &&
    (globalThis as { __ln_host?: unknown }).__ln_host !== null;
  if (!isOnde) return null;
  try {
    const specifier = "onde:plugin";
    const mod = require(specifier) as { list?: () => OndePluginRecord[] };
    return typeof mod.list === "function" ? mod.list() : null;
  } catch {
    return null;
  }
}

function resolveHostTarget(ctx: PluginCommandContext): SdkTarget {
  return ctx.hostTarget ?? detectHostTarget();
}

function resolveRuntimeVersion(ctx: PluginCommandContext): string | null {
  return ctx.runtimeVersion !== undefined ? ctx.runtimeVersion : detectOndeVersion();
}

/** Normalize an archive path relative to `projectDir` when inside it, else keep as provided. */
function normalizeDeclaredSource(projectDir: string, rawPath: string): string {
  const absProject = resolve(projectDir);
  const absArchive = isAbsolute(rawPath) ? resolve(rawPath) : resolve(absProject, rawPath);
  const rel = relative(absProject, absArchive);
  if (!rel.startsWith("..") && !isAbsolute(rel)) {
    const posix = rel.split(sep).join("/");
    return posix.startsWith("./") ? posix : `./${posix}`;
  }
  return rawPath;
}

export function validateTargetOverride(value: string): SdkTarget {
  if ((SDK_TARGETS as readonly string[]).includes(value)) {
    return value as SdkTarget;
  }
  throw new PluginError(
    "ERR_PLUGIN_TARGET",
    `unknown --target ${JSON.stringify(value)}; expected one of: ${SDK_TARGETS.join(", ")}`,
  );
}

/** `tuckbox plugin pack [dir] [-o <file.tar.zst>] [--level <1-22>]` */
export function pluginPack(
  ctx: PluginCommandContext,
  sourceDir: string,
  options: { outPath?: string; level?: number } = {},
): number {
  const targetDir = isAbsolute(sourceDir) ? sourceDir : resolve(ctx.dir, sourceDir);
  const resolvedOut =
    options.outPath !== undefined
      ? isAbsolute(options.outPath)
        ? options.outPath
        : resolve(ctx.dir, options.outPath)
      : undefined;
  const result = packPlugin(targetDir, { outPath: resolvedOut, level: options.level });
  const relOut = relative(ctx.dir, result.outPath);
  const displayOut = relOut.startsWith("..") ? result.outPath : relOut.split(sep).join("/");
  ctx.out(
    `packed ${result.manifest.name}@${result.manifest.version} (${result.manifest.target}) -> ${displayOut} (${result.size} bytes, ${result.fileCount} files, sha256=${result.sha256})`,
  );
  return 0;
}

/** `tuckbox plugin add <archive.tar.zst>...` */
export function pluginAdd(ctx: PluginCommandContext, archivePaths: readonly string[]): number {
  const hostTarget = resolveHostTarget(ctx);
  const runtimeVersion = resolveRuntimeVersion(ctx);
  const set = readPluginSet(ctx.dir) ?? emptyPluginSet();
  const lock = readPluginLock(ctx.dir) ?? emptyPluginLock();
  const byId = new Map<string, PluginLockEntry>(lock.plugins.map((e) => [e.id, e]));
  const livePlugins = tryOndePluginList();

  for (const rawPath of archivePaths) {
    const declaredSource = normalizeDeclaredSource(ctx.dir, rawPath);
    const resolvedArchive = isAbsolute(rawPath) ? rawPath : resolve(ctx.dir, rawPath);
    if (existsSync(resolvedArchive)) {
      const archiveSha256 = sha256Hex(readFileSync(resolvedArchive));
      const existing = [...byId.values()].find((candidate) => candidate.sha256 === archiveSha256);
      if (existing !== undefined) {
        set.plugins[existing.id] = { source: declaredSource };
        byId.set(existing.id, { ...existing, source: declaredSource });
        prunePluginStore(ctx.dir, existing.id, existing.sha256);
        ctx.out(`skipped ${existing.id}@${existing.version} (already installed)`);
        continue;
      }
    }
    const entry = installPluginArchive(ctx.dir, rawPath, {
      declaredSource,
      hostTarget,
      runtimeVersion,
      ignoreEngines: ctx.ignoreEngines,
    });
    const previous = byId.get(entry.id);
    set.plugins[entry.id] = { source: declaredSource };
    byId.set(entry.id, entry);

    if (livePlugins !== null) {
      const builtin = livePlugins.find((p) => p.id === entry.id && p.builtin);
      if (builtin !== undefined) {
        ctx.err(
          `warning: ${entry.id} is also provided by the built-in plugin root (${builtin.dir}) and will be shadowed`,
        );
      }
    }

    if (previous !== undefined && previous.version !== entry.version) {
      ctx.out(
        `updated ${entry.id} from ${previous.version} to ${entry.version} (${entry.target}) -> ${entry.dir}`,
      );
    } else {
      if (previous !== undefined && previous.version === entry.version) {
        ctx.err(
          `warning: ${entry.id}@${entry.version} is already installed with a different fingerprint; replacing`,
        );
      }
      ctx.out(`added ${entry.id}@${entry.version} (${entry.target}) -> ${entry.dir}`);
    }
  }

  writePluginSet(ctx.dir, set);
  writePluginLock(ctx.dir, {
    format: "onde-plugin-lock/1",
    plugins: [...byId.values()],
  });
  return 0;
}

/** `tuckbox plugin install` — materialize all entries in `onde.plugins.json` and update the lock. */
export function pluginInstall(ctx: PluginCommandContext): number {
  const set = readPluginSet(ctx.dir);
  if (set === null) {
    throw new PluginError("ERR_PLUGIN_MANIFEST", `no ${PLUGIN_SET_FILE} found in ${ctx.dir}`);
  }
  const hostTarget = resolveHostTarget(ctx);
  const runtimeVersion = resolveRuntimeVersion(ctx);
  const entries: PluginLockEntry[] = [];

  for (const id of Object.keys(set.plugins).sort()) {
    const spec = set.plugins[id]!;
    const entry = installPluginArchive(ctx.dir, spec.source, {
      declaredSource: spec.source,
      hostTarget,
      runtimeVersion,
      ignoreEngines: ctx.ignoreEngines,
    });
    if (entry.id !== id) {
      throw new PluginError(
        "ERR_PLUGIN_MANIFEST",
        `${PLUGIN_SET_FILE} declares ${id} at ${spec.source}, but archive manifest names ${entry.id}`,
      );
    }
    entries.push(entry);
    if (ctx.verbose) {
      ctx.out(`installed ${entry.id}@${entry.version} (${entry.target}) -> ${entry.dir}`);
    }
  }

  writePluginLock(ctx.dir, { format: "onde-plugin-lock/1", plugins: entries });
  ctx.out(`installed ${entries.length} plugin${entries.length === 1 ? "" : "s"}`);
  return 0;
}

/** `tuckbox plugin ci` — strictly replay `onde.plugins.lock`, checking declaration & archive hashes. */
export function pluginCi(ctx: PluginCommandContext): number {
  const set = readPluginSet(ctx.dir);
  if (set === null) {
    throw new PluginError("ERR_PLUGIN_MANIFEST", `no ${PLUGIN_SET_FILE} found in ${ctx.dir}`);
  }
  const lock = readPluginLock(ctx.dir);
  if (lock === null) {
    throw new PluginError("ERR_PLUGIN_MANIFEST", `no ${PLUGIN_LOCK_FILE} found in ${ctx.dir}`);
  }

  const declaredIds = Object.keys(set.plugins).sort();
  const lockedById = new Map(lock.plugins.map((e) => [e.id, e]));
  const lockedIds = [...lockedById.keys()].sort();

  if (
    declaredIds.length !== lockedIds.length ||
    declaredIds.some((id, idx) => id !== lockedIds[idx])
  ) {
    throw new PluginError(
      "ERR_PLUGIN_LOCK_MISMATCH",
      `${PLUGIN_SET_FILE} and ${PLUGIN_LOCK_FILE} disagree on plugin ids`,
    );
  }
  for (const id of declaredIds) {
    const spec = set.plugins[id]!;
    const locked = lockedById.get(id)!;
    if (spec.source !== locked.source) {
      throw new PluginError(
        "ERR_PLUGIN_LOCK_MISMATCH",
        `${PLUGIN_SET_FILE} and ${PLUGIN_LOCK_FILE} disagree on source for ${id}`,
      );
    }
  }

  const hostTarget = resolveHostTarget(ctx);
  const runtimeVersion = resolveRuntimeVersion(ctx);

  for (const id of declaredIds) {
    const locked = lockedById.get(id)!;
    const installed = installPluginArchive(ctx.dir, locked.source, {
      declaredSource: locked.source,
      hostTarget,
      runtimeVersion,
      ignoreEngines: ctx.ignoreEngines,
      expectedSha256: locked.sha256,
    });
    if (installed.id !== locked.id || installed.version !== locked.version) {
      throw new PluginError(
        "ERR_PLUGIN_INTEGRITY",
        `replayed plugin ${installed.id}@${installed.version} disagrees with lock entry ${locked.id}@${locked.version}`,
      );
    }
    const verified = verifyPluginEntry(ctx.dir, locked);
    if (!verified.ok) {
      throw new PluginError(
        "ERR_PLUGIN_INTEGRITY",
        `replayed files for ${id} disagree with ${PLUGIN_LOCK_FILE}`,
      );
    }
  }

  ctx.out(`ci installed ${declaredIds.length} plugin${declaredIds.length === 1 ? "" : "s"}`);
  return 0;
}

/** `tuckbox plugin verify` — check every file in `plugins/<id>/` against `onde.plugins.lock`. */
export function pluginVerify(ctx: PluginCommandContext): number {
  const lock = readPluginLock(ctx.dir);
  if (lock === null) {
    throw new PluginError("ERR_PLUGIN_MANIFEST", `no ${PLUGIN_LOCK_FILE} found in ${ctx.dir}`);
  }
  if (lock.plugins.length === 0) {
    ctx.out("verified 0 plugins");
    return 0;
  }

  let drifted = 0;
  const sorted = [...lock.plugins].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  for (const entry of sorted) {
    const result = verifyPluginEntry(ctx.dir, entry);
    if (result.ok) {
      ctx.out(`ok       ${entry.id}@${entry.version} (${Object.keys(entry.files).length} files)`);
    } else {
      drifted += 1;
      ctx.err(`DRIFT    ${entry.id}@${entry.version}:`);
      for (const path of result.missing) ctx.err(`  missing:    ${path}`);
      for (const path of result.modified) ctx.err(`  modified:   ${path}`);
      for (const path of result.unexpected) ctx.err(`  unexpected: ${path}`);
    }
  }

  if (drifted > 0) return 1;
  ctx.out(`verified ${sorted.length} plugin${sorted.length === 1 ? "" : "s"}`);
  return 0;
}

/** `tuckbox plugin remove <id>...` — remove managed plugins; refuse hand-vendored directories. */
export function pluginRemove(ctx: PluginCommandContext, ids: readonly string[]): number {
  const lock = readPluginLock(ctx.dir);
  const set = readPluginSet(ctx.dir) ?? emptyPluginSet();
  const remaining = new Map<string, PluginLockEntry>((lock?.plugins ?? []).map((e) => [e.id, e]));
  const uniqueIds = [...new Set(ids)];

  // Validate ALL requested plugin IDs and paths before deleting anything on disk so a bad or
  // unowned ID cannot cause partial deletion.
  for (const id of uniqueIds) {
    const owned = remaining.get(id);
    if (owned === undefined) {
      throw new PluginError(
        "ERR_PLUGIN_UNOWNED",
        `plugin ${id} is not managed by ${PLUGIN_LOCK_FILE}; refusing to delete`,
      );
    }
    resolveSafePluginDir(ctx.dir, owned);
  }

  for (const id of uniqueIds) {
    removeManagedPlugin(ctx.dir, id, lock);
    delete set.plugins[id];
    remaining.delete(id);
    ctx.out(`removed ${id}`);
  }

  writePluginSet(ctx.dir, set);
  writePluginLock(ctx.dir, {
    format: "onde-plugin-lock/1",
    plugins: [...remaining.values()],
  });
  return 0;
}

/** Scan `<projectDir>/plugins/` for hand-vendored directories not tracked in `onde.plugins.lock`. */
function scanVendoredPlugins(
  projectDir: string,
  lockedIds: ReadonlySet<string>,
): Array<{ id: string; version: string; target: string }> {
  const pluginsRoot = join(projectDir, "plugins");
  if (!existsSync(pluginsRoot)) return [];

  const found: Array<{ id: string; dir: string }> = [];
  for (const name of readdirSync(pluginsRoot).sort()) {
    if (name.startsWith(".")) continue;
    const full = join(pluginsRoot, name);
    if (!lstatSync(full).isDirectory()) continue;
    if (name.startsWith("@")) {
      for (const child of readdirSync(full).sort()) {
        if (child.startsWith(".")) continue;
        const childDir = join(full, child);
        if (lstatSync(childDir).isDirectory()) {
          found.push({ id: `${name}/${child}`, dir: childDir });
        }
      }
    } else {
      found.push({ id: name, dir: full });
    }
  }

  const vendored: Array<{ id: string; version: string; target: string }> = [];
  for (const item of found) {
    if (lockedIds.has(item.id)) continue;
    let version = "unversioned";
    let target = "unknown";
    const manifestPath = join(item.dir, "onde.plugin.json");
    if (existsSync(manifestPath)) {
      try {
        const parsed = JSON.parse(readFileSync(manifestPath, "utf8")) as {
          version?: unknown;
          target?: unknown;
        };
        if (typeof parsed.version === "string") version = parsed.version;
        if (typeof parsed.target === "string") target = parsed.target;
      } catch {
        // Keep unversioned/unknown for unreadable/corrupt vendored manifests.
      }
    }
    vendored.push({ id: item.id, version, target });
  }
  return vendored;
}

function canonicalPath(p: string): string {
  try {
    return realpathSync(p);
  } catch {
    return resolve(p);
  }
}

function isShadowedByEnvPluginPath(id: string, expectedProjectDir: string): boolean {
  const envPath = process.env["ONDE_PLUGIN_PATH"];
  if (!envPath) return false;
  for (const rawRoot of envPath.split(delimiter)) {
    const rootDir = rawRoot.trim();
    if (rootDir.length === 0) continue;
    const candidate = join(rootDir, ...id.split("/"));
    try {
      if (statSync(candidate).isDirectory() && canonicalPath(candidate) !== expectedProjectDir) {
        return true;
      }
    } catch {
      // Ignore missing or unreadable env roots.
    }
  }
  return false;
}

/** `tuckbox plugin ls` — list locked plugins, hand-vendored plugins, and built-ins on onde. */
export function pluginLs(ctx: PluginCommandContext): number {
  const lock = readPluginLock(ctx.dir);
  const locked = [...(lock?.plugins ?? [])].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const lockedIds = new Set(locked.map((e) => e.id));
  const vendored = scanVendoredPlugins(ctx.dir, lockedIds);
  const live = tryOndePluginList();
  const builtins = live?.filter((r) => r.builtin) ?? [];
  const builtinIds = new Set(builtins.map((r) => r.id));

  const isShadowed = (id: string): boolean => {
    if (builtinIds.has(id)) return true;
    const expectedDir = canonicalPath(join(ctx.dir, "plugins", ...id.split("/")));
    if (live !== null) {
      if (live.some((r) => r.id === id && r.active && canonicalPath(r.dir) !== expectedDir)) {
        return true;
      }
      if (live.some((r) => r.id === id && canonicalPath(r.dir) === expectedDir && r.reason === "shadowed")) {
        return true;
      }
    }
    return isShadowedByEnvPluginPath(id, expectedDir);
  };

  if (locked.length === 0 && vendored.length === 0 && builtins.length === 0) {
    ctx.out("(no plugins installed)");
    return 0;
  }

  for (const entry of locked) {
    const verified = verifyPluginEntry(ctx.dir, entry);
    const status = verified.ok ? "ok" : "drifted";
    const shadowNote = isShadowed(entry.id) ? " [shadowed]" : "";
    ctx.out(`${entry.id}@${entry.version} (${entry.target}) [${status}]${shadowNote}`);
  }

  for (const item of vendored) {
    const shadowNote = isShadowed(item.id) ? " [shadowed]" : "";
    ctx.out(`${item.id}@${item.version} (${item.target}) [vendored]${shadowNote}`);
  }

  for (const record of builtins) {
    const ver = record.manifest?.version ?? "unversioned";
    const target = record.manifest?.target ?? "unknown";
    const note = record.reason !== null ? ` [${record.reason}]` : "";
    ctx.out(`${record.id}@${ver} (${target}) [built-in]${note}`);
  }

  return 0;
}
