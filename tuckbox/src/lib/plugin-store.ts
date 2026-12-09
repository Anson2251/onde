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
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

import type {
  PluginLock,
  PluginLockEntry,
  PluginManifest,
  SdkTarget,
  TarEntry,
  TarPackEntry,
} from "../types";
import { PluginError, validatePluginManifest } from "./plugin-manifest";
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

function insideRoot(root: string, target: string): boolean {
  const resolvedRoot = resolve(root);
  const resolvedTarget = resolve(target);
  return resolvedTarget === resolvedRoot || resolvedTarget.startsWith(`${resolvedRoot}${sep}`);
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

  // Content-addressed store unpack (atomic rename into `.tuckbox/store/plugins/<sha256>`).
  const storeRoot = join(root, ".tuckbox", "store", "plugins");
  const storeDir = join(storeRoot, sha256);
  if (!existsSync(storeDir)) {
    mkdirSync(storeRoot, { recursive: true });
    const stageDir = join(storeRoot, `.tmp-${sha256.slice(0, 12)}-${process.pid}-${Date.now()}`);
    mkdirSync(stageDir, { recursive: true });
    try {
      for (const file of regularFiles) {
        const dest = join(stageDir, file.path);
        if (!insideRoot(stageDir, dest)) {
          throw new TarError("ETARUNSAFE", `path escapes store directory: ${file.path}`);
        }
        mkdirSync(dirname(dest), { recursive: true });
        writeFileSync(dest, file.data, { mode: file.mode });
        chmodSync(dest, file.mode);
      }
      renameSync(stageDir, storeDir);
    } catch (error) {
      rmSync(stageDir, { recursive: true, force: true });
      throw error;
    }
  }

  // Materialize into `<projectDir>/plugins/<id>/`.
  const relDir = `plugins/${manifest.name}`;
  const targetDir = join(root, ...relDir.split("/"));
  if (!insideRoot(join(root, "plugins"), targetDir)) {
    throw new PluginError("ERR_PLUGIN_MANIFEST", `unsafe plugin install path: ${relDir}`);
  }
  rmSync(targetDir, { recursive: true, force: true });
  mkdirSync(targetDir, { recursive: true });

  const fileHashes: Record<string, string> = {};
  for (const file of regularFiles.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))) {
    const src = join(storeDir, file.path);
    const dst = join(targetDir, file.path);
    // Copy rather than hardlink so in-place edits or code-signing inside `plugins/<id>/` can
    // never mutate the content-addressed store under `.tuckbox/store/plugins/<sha256>/`.
    copyWithMode(src, dst, file.mode);
    fileHashes[file.path] = sha256Hex(file.data);
  }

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
  const root = resolve(projectDir);
  const pluginDir = join(root, ...entry.dir.split("/"));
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
  const pluginDir = join(root, ...owned.dir.split("/"));
  rmSync(pluginDir, { recursive: true, force: true });

  // Clean up an empty `@scope` parent directory under `plugins/`.
  if (id.startsWith("@")) {
    const scopeDir = dirname(pluginDir);
    if (existsSync(scopeDir) && readdirSync(scopeDir).length === 0) {
      rmSync(scopeDir, { recursive: true, force: true });
    }
  }
}
