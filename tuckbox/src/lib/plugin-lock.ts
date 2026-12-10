/**
 * `onde.plugins.json` (project trust declaration) and `onde.plugins.lock` (per-file integrity
 * lockfile) serialization and atomic I/O (ADR-0012 §3.4).
 */

import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import type { PluginLock, PluginLockEntry, PluginSet, PluginSetEntry } from "../types";
import { isValidPluginName, PluginError } from "./plugin-manifest";

export const PLUGIN_SET_FILE = "onde.plugins.json";
export const PLUGIN_LOCK_FILE = "onde.plugins.lock";

/**
 * Return true iff `entryDir` is a normalized relative POSIX path matching `plugins/<id>` with
 * no traversal segments, backslashes, or NUL bytes.
 */
export function isValidPluginEntryDir(id: string, entryDir: string): boolean {
  if (!isValidPluginName(id)) return false;
  if (
    entryDir.length === 0 ||
    entryDir.startsWith("/") ||
    entryDir.includes("\\") ||
    entryDir.includes("\0")
  ) {
    return false;
  }
  const parts = entryDir.split("/");
  if (parts.some((part) => part === "" || part === "." || part === "..")) {
    return false;
  }
  return entryDir === `plugins/${id}`;
}

function isValidRelativeFilePath(relPath: string): boolean {
  if (
    relPath.length === 0 ||
    relPath.startsWith("/") ||
    relPath.includes("\\") ||
    relPath.includes("\0")
  ) {
    return false;
  }
  return !relPath.split("/").some((part) => part === "" || part === "." || part === "..");
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function sortRecord<T>(record: Record<string, T>): Record<string, T> {
  const out: Record<string, T> = {};
  for (const key of Object.keys(record).sort()) {
    out[key] = record[key] as T;
  }
  return out;
}

function writeAtomic(filePath: string, text: string): void {
  const tmp = `${filePath}.tmp-${process.pid}-${Date.now()}`;
  writeFileSync(tmp, text, "utf8");
  renameSync(tmp, filePath);
}

/** Create an empty `onde.plugins.json` structure. */
export function emptyPluginSet(): PluginSet {
  return { format: "onde-plugin-set/1", plugins: {} };
}

/** Create an empty `onde.plugins.lock` structure. */
export function emptyPluginLock(): PluginLock {
  return { format: "onde-plugin-lock/1", plugins: [] };
}

/** Deterministically serialize `onde.plugins.json` with sorted plugin ids. */
export function serializePluginSet(set: PluginSet): string {
  const normalized: PluginSet = {
    format: "onde-plugin-set/1",
    plugins: sortRecord(set.plugins),
  };
  return `${JSON.stringify(normalized, null, 2)}\n`;
}

/** Deterministically serialize `onde.plugins.lock` with sorted plugin ids and file hashes. */
export function serializePluginLock(lock: PluginLock): string {
  const sortedPlugins: PluginLockEntry[] = [...lock.plugins]
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .map((entry) => ({
      id: entry.id,
      version: entry.version,
      target: entry.target,
      dir: entry.dir,
      source: entry.source,
      size: entry.size,
      sha256: entry.sha256,
      files: sortRecord(entry.files),
    }));
  const normalized: PluginLock = {
    format: "onde-plugin-lock/1",
    plugins: sortedPlugins,
  };
  return `${JSON.stringify(normalized, null, 2)}\n`;
}

/** Parse and validate `onde.plugins.json`. Returns `null` if the file does not exist. */
export function readPluginSet(dir: string): PluginSet | null {
  const filePath = join(dir, PLUGIN_SET_FILE);
  if (!existsSync(filePath)) return null;

  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(filePath, "utf8"));
  } catch (error) {
    throw new PluginError(
      "ERR_PLUGIN_MANIFEST",
      `cannot parse ${PLUGIN_SET_FILE}: ${(error as Error).message}`,
    );
  }
  if (!isPlainObject(raw)) {
    throw new PluginError("ERR_PLUGIN_MANIFEST", `${PLUGIN_SET_FILE} must be a JSON object`);
  }
  if (raw["format"] !== "onde-plugin-set/1") {
    throw new PluginError(
      "ERR_PLUGIN_FORMAT",
      `unsupported ${PLUGIN_SET_FILE} format: ${JSON.stringify(raw["format"])}`,
    );
  }
  if (!isPlainObject(raw["plugins"])) {
    throw new PluginError("ERR_PLUGIN_MANIFEST", `${PLUGIN_SET_FILE}: "plugins" must be an object`);
  }

  const plugins: Record<string, PluginSetEntry> = {};
  for (const [id, spec] of Object.entries(raw["plugins"])) {
    if (!isValidPluginName(id)) {
      throw new PluginError(
        "ERR_PLUGIN_MANIFEST",
        `${PLUGIN_SET_FILE}: invalid plugin id ${JSON.stringify(id)}`,
      );
    }
    if (!isPlainObject(spec) || typeof spec["source"] !== "string" || spec["source"].length === 0) {
      throw new PluginError(
        "ERR_PLUGIN_MANIFEST",
        `${PLUGIN_SET_FILE}: plugin ${id} must declare a non-empty "source" path`,
      );
    }
    plugins[id] = { source: spec["source"] };
  }

  return { format: "onde-plugin-set/1", plugins };
}

export function writePluginSet(dir: string, set: PluginSet): void {
  writeAtomic(join(dir, PLUGIN_SET_FILE), serializePluginSet(set));
}

/** Parse and validate `onde.plugins.lock`. Returns `null` if the file does not exist. */
export function readPluginLock(dir: string): PluginLock | null {
  const filePath = join(dir, PLUGIN_LOCK_FILE);
  if (!existsSync(filePath)) return null;

  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(filePath, "utf8"));
  } catch (error) {
    throw new PluginError(
      "ERR_PLUGIN_MANIFEST",
      `cannot parse ${PLUGIN_LOCK_FILE}: ${(error as Error).message}`,
    );
  }
  if (!isPlainObject(raw)) {
    throw new PluginError("ERR_PLUGIN_MANIFEST", `${PLUGIN_LOCK_FILE} must be a JSON object`);
  }
  if (raw["format"] !== "onde-plugin-lock/1") {
    throw new PluginError(
      "ERR_PLUGIN_FORMAT",
      `unsupported ${PLUGIN_LOCK_FILE} format: ${JSON.stringify(raw["format"])}`,
    );
  }
  if (!Array.isArray(raw["plugins"])) {
    throw new PluginError("ERR_PLUGIN_MANIFEST", `${PLUGIN_LOCK_FILE}: "plugins" must be an array`);
  }

  const plugins: PluginLockEntry[] = [];
  for (const item of raw["plugins"]) {
    if (!isPlainObject(item)) {
      throw new PluginError("ERR_PLUGIN_MANIFEST", `${PLUGIN_LOCK_FILE}: entry must be an object`);
    }
    const id = item["id"];
    const version = item["version"];
    const target = item["target"];
    const entryDir = item["dir"];
    const source = item["source"];
    const size = item["size"];
    const sha256 = item["sha256"];
    const filesRaw = item["files"];
    if (
      typeof id !== "string" ||
      typeof version !== "string" ||
      typeof target !== "string" ||
      typeof entryDir !== "string" ||
      typeof source !== "string" ||
      typeof size !== "number" ||
      typeof sha256 !== "string" ||
      !isPlainObject(filesRaw)
    ) {
      throw new PluginError(
        "ERR_PLUGIN_MANIFEST",
        `${PLUGIN_LOCK_FILE}: malformed lock entry for ${JSON.stringify(id)}`,
      );
    }
    if (!isValidPluginName(id)) {
      throw new PluginError(
        "ERR_PLUGIN_MANIFEST",
        `${PLUGIN_LOCK_FILE}: invalid plugin id ${JSON.stringify(id)}`,
      );
    }
    if (!isValidPluginEntryDir(id, entryDir)) {
      throw new PluginError(
        "ERR_PLUGIN_MANIFEST",
        `${PLUGIN_LOCK_FILE}: invalid dir ${JSON.stringify(entryDir)} for plugin ${id} (expected plugins/${id})`,
      );
    }
    const files: Record<string, string> = {};
    for (const [relPath, digest] of Object.entries(filesRaw)) {
      if (!isValidRelativeFilePath(relPath)) {
        throw new PluginError(
          "ERR_PLUGIN_MANIFEST",
          `${PLUGIN_LOCK_FILE}: invalid file path ${JSON.stringify(relPath)} for ${id}`,
        );
      }
      if (typeof digest !== "string") {
        throw new PluginError(
          "ERR_PLUGIN_MANIFEST",
          `${PLUGIN_LOCK_FILE}: invalid file digest for ${id}:${relPath}`,
        );
      }
      files[relPath] = digest;
    }
    plugins.push({
      id,
      version,
      target: target as PluginLockEntry["target"],
      dir: entryDir,
      source,
      size,
      sha256,
      files,
    });
  }

  return { format: "onde-plugin-lock/1", plugins };
}

export function writePluginLock(dir: string, lock: PluginLock): void {
  writeAtomic(join(dir, PLUGIN_LOCK_FILE), serializePluginLock(lock));
}
