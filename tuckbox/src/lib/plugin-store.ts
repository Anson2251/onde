/**
 * Local `.tar.zst` plugin packing, content-addressed unpacking, materialization into
 * `plugins/<id>/`, per-file SHA-256 verification, and ownership-safe removal (ADR-0012).
 */

import { createHash } from "node:crypto";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

import type {
  PluginLock,
  PluginLockEntry,
  PluginManifest,
  SdkTarget,
  TarEntry,
  TarPackEntry,
} from "../types";
import { isValidPluginEntryDir } from "./plugin-lock";
import { isValidPluginName, PluginError, validatePluginManifest } from "./plugin-manifest";
import { list, pack, TarError } from "./tar";
import { zstdCompress, zstdDecompress } from "./zstd";

const SKIP_DIRS = new Set([".git", "node_modules"]);
const SKIP_FILES = new Set([".DS_Store"]);

export function sha256Hex(data: Buffer): string {
  return createHash("sha256").update(data).digest("hex");
}

function copyWithMode(from: string, to: string, mode: number): void {
  mkdirSync(dirname(to), { recursive: true });
  copyFileSync(from, to);
  chmodSync(to, mode);
}
/** Default output filename for `tuckbox plugin pack` (e.g. `acme-geo-1.2.0-aarch64-apple-darwin.tar.zst`). */
export function defaultArchiveName(manifest: PluginManifest): string {
  const safeName = manifest.name.replace(/^@/, "").replace(/\//g, "-");
  return `${safeName}-${manifest.version}-${manifest.target}.tar.zst`;
}

/**
 * Recursively collect all regular files under `rootDir` as normalized POSIX entries.
 * Symlinks are refused (`ETARUNSAFE`) so packed archives never smuggle link targets.
 */
export function collectDirectoryFiles(rootDir: string): TarPackEntry[] {
  const entries: TarPackEntry[] = [];
  const root = resolve(rootDir);

  function walk(current: string): void {
    const names = readdirSync(current).sort();
    for (const name of names) {
      const full = join(current, name);
      const st = lstatSync(full);
      if (st.isSymbolicLink()) {
        throw new TarError("ETARUNSAFE", `refusing to pack symlink: ${relative(root, full)}`);
      }
      if (st.isDirectory()) {
        if (SKIP_DIRS.has(name)) continue;
        walk(full);
      } else if (st.isFile()) {
        if (SKIP_FILES.has(name)) continue;
        const rel = relative(root, full).split(sep).join("/");
        const execBit = (st.mode & 0o111) !== 0;
        entries.push({
          path: rel,
          data: readFileSync(full),
          mode: execBit ? 0o755 : 0o644,
        });
      }
    }
  }

  walk(root);
  return entries;
}

export interface PackResult {
  outPath: string;
  manifest: PluginManifest;
  size: number;
  sha256: string;
  fileCount: number;
}

/**
 * Validate a plugin directory and pack it into a deterministic `.tar.zst` archive.
 */
export function packPlugin(
  sourceDir: string,
  options: { outPath?: string; level?: number } = {},
): PackResult {
  const dir = resolve(sourceDir);
  if (!existsSync(dir)) {
    throw new PluginError("ERR_PLUGIN_MANIFEST", `plugin directory does not exist: ${dir}`);
  }

  const files = collectDirectoryFiles(dir);
  const byPath = new Map(files.map((f) => [f.path, f.data]));

  const manifestBuf = byPath.get("onde.plugin.json");
  if (manifestBuf === undefined) {
    throw new PluginError("ERR_PLUGIN_MANIFEST", `missing onde.plugin.json in ${dir}`);
  }
  const pkgBuf = byPath.get("package.json");
  if (pkgBuf === undefined) {
    throw new PluginError("ERR_PLUGIN_MANIFEST", `missing package.json in ${dir}`);
  }

  let rawManifest: unknown;
  let rawPkg: unknown;
  try {
    rawManifest = JSON.parse(manifestBuf.toString("utf8"));
  } catch (error) {
    throw new PluginError(
      "ERR_PLUGIN_MANIFEST",
      `cannot parse onde.plugin.json: ${(error as Error).message}`,
    );
  }
  try {
    rawPkg = JSON.parse(pkgBuf.toString("utf8"));
  } catch (error) {
    throw new PluginError(
      "ERR_PLUGIN_MANIFEST",
      `cannot parse package.json: ${(error as Error).message}`,
    );
  }

  // Validate format/schema/artifacts/`"any"` guard without host-target restriction so an author can
  // pack any valid target archive.
  const manifest = validatePluginManifest(
    rawManifest,
    rawPkg,
    files.map((f) => f.path),
    { ignoreEngines: true },
  );

  const tarBytes = pack(files);
  const zstBytes = zstdCompress(tarBytes, options.level ?? 3);

  const outPath = resolve(options.outPath ?? defaultArchiveName(manifest));
  mkdirSync(dirname(outPath), { recursive: true });
  const tmp = `${outPath}.tmp-${process.pid}-${Date.now()}`;
  writeFileSync(tmp, zstBytes);
  renameSync(tmp, outPath);

  return {
    outPath,
    manifest,
    size: zstBytes.length,
    sha256: sha256Hex(zstBytes),
    fileCount: files.length,
  };
}

function strictlyInsideRoot(root: string, target: string): boolean {
  const resolvedRoot = resolve(root);
  const resolvedTarget = resolve(target);
  return resolvedTarget.startsWith(`${resolvedRoot}${sep}`);
}

/**
 * Validate a lock entry's `id` and `dir` and return the resolved directory strictly inside
 * `<projectDir>/plugins/`.
 */
export function resolveSafePluginDir(
  projectDir: string,
  entry: Pick<PluginLockEntry, "id" | "dir">,
): string {
  if (!isValidPluginName(entry.id) || !isValidPluginEntryDir(entry.id, entry.dir)) {
    throw new PluginError(
      "ERR_PLUGIN_MANIFEST",
      `unsafe plugin directory ${JSON.stringify(entry.dir)} for plugin ${JSON.stringify(entry.id)}`,
    );
  }
  const root = resolve(projectDir);
  const pluginsRoot = join(root, "plugins");
  const pluginDir = resolve(root, ...entry.dir.split("/"));
  if (!strictlyInsideRoot(pluginsRoot, pluginDir)) {
    throw new PluginError(
      "ERR_PLUGIN_MANIFEST",
      `plugin directory ${JSON.stringify(entry.dir)} escapes ${pluginsRoot}`,
    );
  }
  return pluginDir;
}

/**
 * Verify that an existing content-addressed store directory still contains the exact expected
 * regular files and SHA-256 digests before reusing it.
 */
function isStoreDirValid(
  storeDir: string,
  expectedFiles: ReadonlyArray<{ path: string; hash: string }>,
): boolean {
  if (!existsSync(storeDir)) return false;
  let rootStat;
  try {
    rootStat = lstatSync(storeDir);
  } catch {
    return false;
  }
  if (!rootStat.isDirectory()) return false;

  const expectedByPath = new Map(expectedFiles.map((f) => [f.path, f.hash]));
  const seen = new Set<string>();

  function walk(current: string): boolean {
    let names: string[];
    try {
      names = readdirSync(current);
    } catch {
      return false;
    }
    for (const name of names) {
      const full = join(current, name);
      let st;
      try {
        st = lstatSync(full);
      } catch {
        return false;
      }
      if (st.isSymbolicLink()) return false;
      if (st.isDirectory()) {
        if (!walk(full)) return false;
      } else if (st.isFile()) {
        const rel = relative(storeDir, full).split(sep).join("/");
        const want = expectedByPath.get(rel);
        if (want === undefined) return false;
        let actual: string;
        try {
          actual = sha256Hex(readFileSync(full));
        } catch {
          return false;
        }
        if (actual !== want) return false;
        seen.add(rel);
      } else {
        return false;
      }
    }
    return true;
  }

  return walk(storeDir) && seen.size === expectedByPath.size;
}

function uniqueTmpSuffix(): string {
  return `${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
}

/** Atomically swap a freshly staged directory into `targetDir`, rolling back on rename failure. */
function atomicSwapDir(stageDir: string, targetDir: string): void {
  if (!existsSync(targetDir)) {
    renameSync(stageDir, targetDir);
    return;
  }
  const backupDir = join(dirname(targetDir), `.bak-${basename(targetDir)}-${uniqueTmpSuffix()}`);
  renameSync(targetDir, backupDir);
  try {
    renameSync(stageDir, targetDir);
  } catch (error) {
    try {
      renameSync(backupDir, targetDir);
    } catch {
      // Best-effort rollback.
    }
    throw error;
  }
  rmSync(backupDir, { recursive: true, force: true });
}

/**
 * Remove stored copies of a plugin other than the active fingerprint. The store is
 * content-addressed, so superseded versions would otherwise accumulate forever.
 */
export function prunePluginStore(
  projectDir: string,
  id: string,
  keepSha256: string | null,
): number {
  const storeRoot = join(resolve(projectDir), ".tuckbox", "store", "plugins");
  if (!existsSync(storeRoot)) return 0;

  let removed = 0;
  for (const name of readdirSync(storeRoot)) {
    if (name.startsWith(".") || name === keepSha256) continue;
    const dir = join(storeRoot, name);
    let st;
    try {
      st = lstatSync(dir);
    } catch {
      continue;
    }
    if (!st.isDirectory() || st.isSymbolicLink()) continue;

    let storedId: string | null = null;
    try {
      const raw = JSON.parse(readFileSync(join(dir, "onde.plugin.json"), "utf8")) as unknown;
      if (raw && typeof raw === "object" && !Array.isArray(raw)) {
        const nameValue = (raw as Record<string, unknown>)["name"];
        if (typeof nameValue === "string") storedId = nameValue;
      }
    } catch {
      continue;
    }
    if (storedId !== id) continue;

    rmSync(dir, { recursive: true, force: true });
    removed += 1;
  }
  return removed;
}

export interface InstallArchiveOptions {
  /** Source string recorded in `onde.plugins.lock` (e.g. relative path from project root). */
  declaredSource: string;
  hostTarget: SdkTarget;
  runtimeVersion?: string | null;
  ignoreEngines?: boolean;
  /** When set (`ci` mode), archive SHA-256 must match before decompression. */
  expectedSha256?: string;
}

/**
 * Verify, unpack into `.tuckbox/store/plugins/<sha256>/`, and materialize a `.tar.zst` plugin
 * archive into `<projectDir>/plugins/<id>/`.
 */
export function installPluginArchive(
  projectDir: string,
  archivePath: string,
  options: InstallArchiveOptions,
): PluginLockEntry {
  const root = resolve(projectDir);
  const resolvedArchive = isAbsolute(archivePath) ? archivePath : resolve(root, archivePath);
  if (!existsSync(resolvedArchive)) {
    throw new PluginError(
      "ERR_PLUGIN_NOT_FOUND",
      `plugin archive not found: ${options.declaredSource}`,
    );
  }

  const zstBytes = readFileSync(resolvedArchive);
  const sha256 = sha256Hex(zstBytes);
  if (options.expectedSha256 !== undefined && sha256 !== options.expectedSha256) {
    throw new PluginError(
      "ERR_PLUGIN_INTEGRITY",
      `archive sha256 mismatch for ${options.declaredSource}: expected ${options.expectedSha256}, got ${sha256}`,
    );
  }

  let tarBytes: Buffer;
  try {
    tarBytes = zstdDecompress(zstBytes);
  } catch (error) {
    throw new PluginError(
      "ERR_PLUGIN_INTEGRITY",
      `cannot decompress zstd plugin archive ${options.declaredSource}: ${(error as Error).message}`,
    );
  }

  const entries: TarEntry[] = list(tarBytes);
  const regularFiles: Array<{ path: string; data: Buffer; mode: number }> = [];
  const fileMap = new Map<string, Buffer>();

  for (const entry of entries) {
    if (entry.type === "symlink" || entry.type === "hardlink") {
      throw new TarError("ETARUNSAFE", `refusing ${entry.type} in plugin archive: ${entry.path}`);
    }
    if (entry.type === "file" && entry.data !== null) {
      if (fileMap.has(entry.path)) {
        throw new TarError("ETARBALL", `duplicate file in plugin archive: ${entry.path}`);
      }
      const execBit = (entry.mode & 0o111) !== 0;
      const safeMode = execBit ? 0o755 : 0o644;
      fileMap.set(entry.path, entry.data);
      regularFiles.push({ path: entry.path, data: entry.data, mode: safeMode });
    }
  }

  const manifestBuf = fileMap.get("onde.plugin.json");
  if (manifestBuf === undefined) {
    throw new PluginError(
      "ERR_PLUGIN_MANIFEST",
      `plugin archive ${options.declaredSource} is missing onde.plugin.json`,
    );
  }
  const pkgBuf = fileMap.get("package.json");
  if (pkgBuf === undefined) {
    throw new PluginError(
      "ERR_PLUGIN_MANIFEST",
      `plugin archive ${options.declaredSource} is missing package.json`,
    );
  }

  let rawManifest: unknown;
  let rawPkg: unknown;
  try {
    rawManifest = JSON.parse(manifestBuf.toString("utf8"));
  } catch (error) {
    throw new PluginError(
      "ERR_PLUGIN_MANIFEST",
      `cannot parse onde.plugin.json: ${(error as Error).message}`,
    );
  }
  try {
    rawPkg = JSON.parse(pkgBuf.toString("utf8"));
  } catch (error) {
    throw new PluginError(
      "ERR_PLUGIN_MANIFEST",
      `cannot parse package.json: ${(error as Error).message}`,
    );
  }

  const manifest = validatePluginManifest(
    rawManifest,
    rawPkg,
    regularFiles.map((f) => f.path),
    {
      hostTarget: options.hostTarget,
      runtimeVersion: options.runtimeVersion,
      ignoreEngines: options.ignoreEngines,
    },
  );

  const sortedFiles = [...regularFiles]
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
    .map((file) => ({ ...file, hash: sha256Hex(file.data) }));

  // Content-addressed store unpack (verify before reusing; atomic swap into `.tuckbox/store/plugins/<sha256>`).
  const storeRoot = join(root, ".tuckbox", "store", "plugins");
  const storeDir = join(storeRoot, sha256);
  if (!isStoreDirValid(storeDir, sortedFiles)) {
    mkdirSync(storeRoot, { recursive: true });
    const stageDir = join(storeRoot, `.tmp-${sha256.slice(0, 12)}-${uniqueTmpSuffix()}`);
    mkdirSync(stageDir, { recursive: true });
    try {
      for (const file of sortedFiles) {
        const dest = join(stageDir, file.path);
        if (!strictlyInsideRoot(stageDir, dest)) {
          throw new TarError("ETARUNSAFE", `path escapes store directory: ${file.path}`);
        }
        mkdirSync(dirname(dest), { recursive: true });
        writeFileSync(dest, file.data, { mode: file.mode });
        chmodSync(dest, file.mode);
      }
      atomicSwapDir(stageDir, storeDir);
    } catch (error) {
      rmSync(stageDir, { recursive: true, force: true });
      throw error;
    }
  }

  // Atomically materialize into `<projectDir>/plugins/<id>/` via a sibling staging directory.
  const relDir = `plugins/${manifest.name}`;
  const targetDir = resolveSafePluginDir(root, { id: manifest.name, dir: relDir });
  mkdirSync(dirname(targetDir), { recursive: true });
  const stageTargetDir = join(
    dirname(targetDir),
    `.tmp-${basename(targetDir)}-${uniqueTmpSuffix()}`,
  );
  mkdirSync(stageTargetDir, { recursive: true });

  const fileHashes: Record<string, string> = {};
  try {
    for (const file of sortedFiles) {
      const src = join(storeDir, file.path);
      const dst = join(stageTargetDir, file.path);
      if (!strictlyInsideRoot(stageTargetDir, dst)) {
        throw new TarError("ETARUNSAFE", `path escapes plugin directory: ${file.path}`);
      }
      // Copy rather than hardlink so in-place edits or code-signing inside `plugins/<id>/` can
      // never mutate the content-addressed store under `.tuckbox/store/plugins/<sha256>/`.
      copyWithMode(src, dst, file.mode);
      fileHashes[file.path] = file.hash;
    }
    atomicSwapDir(stageTargetDir, targetDir);
  } catch (error) {
    rmSync(stageTargetDir, { recursive: true, force: true });
    throw error;
  }

  prunePluginStore(root, manifest.name, sha256);

  return {
    id: manifest.name,
    version: manifest.version,
    target: manifest.target,
    dir: relDir,
    source: options.declaredSource,
    size: zstBytes.length,
    sha256,
    files: fileHashes,
  };
}

export interface VerifyResult {
  id: string;
  ok: boolean;
  missing: string[];
  modified: string[];
  unexpected: string[];
}

/**
 * Verify every file on disk under `<projectDir>/<entry.dir>` against the per-file SHA-256 map in
 * `onde.plugins.lock`.
 */
export function verifyPluginEntry(projectDir: string, entry: PluginLockEntry): VerifyResult {
  const pluginDir = resolveSafePluginDir(projectDir, entry);
  const expected = entry.files;
  const missing: string[] = [];
  const modified: string[] = [];
  const unexpected: string[] = [];

  if (!existsSync(pluginDir)) {
    for (const relPath of Object.keys(expected).sort()) {
      missing.push(relPath);
    }
    return { id: entry.id, ok: false, missing, modified, unexpected };
  }

  const seen = new Set<string>();
  function walk(current: string): void {
    const names = readdirSync(current).sort();
    for (const name of names) {
      const full = join(current, name);
      const st = lstatSync(full);
      if (st.isDirectory()) {
        walk(full);
      } else {
        const rel = relative(pluginDir, full).split(sep).join("/");
        seen.add(rel);
        const wantHash = expected[rel];
        if (wantHash === undefined) {
          unexpected.push(rel);
        } else if (!st.isFile()) {
          modified.push(rel);
        } else {
          const actual = sha256Hex(readFileSync(full));
          if (actual !== wantHash) modified.push(rel);
        }
      }
    }
  }
  walk(pluginDir);

  for (const relPath of Object.keys(expected).sort()) {
    if (!seen.has(relPath)) missing.push(relPath);
  }

  missing.sort();
  modified.sort();
  unexpected.sort();

  return {
    id: entry.id,
    ok: missing.length === 0 && modified.length === 0 && unexpected.length === 0,
    missing,
    modified,
    unexpected,
  };
}

/**
 * Remove a managed plugin directory. Refuses with `ERR_PLUGIN_UNOWNED` if `id` is not recorded in
 * `onde.plugins.lock` so hand-vendored plugins are never deleted.
 */
export function removeManagedPlugin(projectDir: string, id: string, lock: PluginLock | null): void {
  const owned = lock?.plugins.find((entry) => entry.id === id);
  if (owned === undefined) {
    throw new PluginError(
      "ERR_PLUGIN_UNOWNED",
      `plugin ${id} is not managed by ${"onde.plugins.lock"}; refusing to delete`,
    );
  }
  const root = resolve(projectDir);
  const pluginsRoot = join(root, "plugins");
  const pluginDir = resolveSafePluginDir(root, owned);
  rmSync(pluginDir, { recursive: true, force: true });
  prunePluginStore(root, id, null);

  // Clean up an empty `@scope` parent directory under `plugins/`.
  if (id.startsWith("@")) {
    const scopeDir = dirname(pluginDir);
    if (
      strictlyInsideRoot(pluginsRoot, scopeDir) &&
      existsSync(scopeDir) &&
      readdirSync(scopeDir).length === 0
    ) {
      rmSync(scopeDir, { recursive: true, force: true });
    }
  }
}
