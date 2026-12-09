/**
 * `onde.plugin.json` manifest validation and target triple helpers (ADR-0012 §4).
 *
 * Pure except for `detectHostTarget()`: all validation rules are deterministic and produce the
 * stable `ERR_PLUGIN_*` error codes shared across tests and CLI output.
 */

import { existsSync } from "node:fs";

import type { PluginManifest, PluginTarget, SdkTarget } from "../types";
import { satisfies, valid, validRange } from "./semver";

/** The exact 8 SDK Rust target triples (ADR-0012 §4.1). */
export const SDK_TARGETS: readonly SdkTarget[] = [
  "aarch64-apple-darwin",
  "x86_64-apple-darwin",
  "aarch64-unknown-linux-gnu",
  "x86_64-unknown-linux-gnu",
  "aarch64-unknown-linux-musl",
  "x86_64-unknown-linux-musl",
  "x86_64-pc-windows-msvc",
  "aarch64-pc-windows-msvc",
];

const SDK_TARGET_SET = new Set<string>(SDK_TARGETS);

export class PluginError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "PluginError";
    this.code = code;
  }
}

/** Valid npm package-name grammar (unscoped or `@scope/name`, no subpaths or traversal). */
export function isValidPluginName(name: string): boolean {
  if (typeof name !== "string" || name.length === 0 || name.length > 214) return false;
  if (name.includes("..")) return false;
  if (name.startsWith("@")) {
    const parts = name.split("/");
    if (parts.length !== 2) return false;
    const scope = parts[0]?.slice(1) ?? "";
    const pkg = parts[1] ?? "";
    return /^[a-z0-9][a-z0-9._-]*$/.test(scope) && /^[a-z0-9][a-z0-9._-]*$/.test(pkg);
  }
  return /^[a-z0-9][a-z0-9._-]*$/.test(name);
}

/** True when a file path names a compiled native shared library. */
export function hasNativeBinaryExtension(filePath: string): boolean {
  const lower = filePath.toLowerCase();
  return (
    lower.endsWith(".dylib") ||
    lower.endsWith(".dll") ||
    lower.endsWith(".so") ||
    /\.so\.[0-9]+(\.[0-9]+)*$/.test(lower)
  );
}

/**
 * Detect the running machine's Rust target triple from `process.platform` and `process.arch`.
 *
 * Returns one of the 8 SDK tuples, or throws `ERR_PLUGIN_TARGET` on an unsupported host.
 */
export function detectHostTarget(): SdkTarget {
  const platform = process.platform;
  const arch = process.arch;

  if (platform === "darwin") {
    if (arch === "arm64") return "aarch64-apple-darwin";
    if (arch === "x64") return "x86_64-apple-darwin";
  } else if (platform === "linux") {
    const isMusl =
      (arch === "x64" && existsSync("/lib/ld-musl-x86_64.so.1")) ||
      (arch === "arm64" && existsSync("/lib/ld-musl-aarch64.so.1"));
    if (arch === "x64") {
      return isMusl ? "x86_64-unknown-linux-musl" : "x86_64-unknown-linux-gnu";
    }
    if (arch === "arm64") {
      return isMusl ? "aarch64-unknown-linux-musl" : "aarch64-unknown-linux-gnu";
    }
  } else if (platform === "win32") {
    if (arch === "x64") return "x86_64-pc-windows-msvc";
    if (arch === "arm64") return "aarch64-pc-windows-msvc";
  }

  throw new PluginError(
    "ERR_PLUGIN_TARGET",
    `unsupported host platform/arch: ${platform}/${arch}`,
  );
}

/**
 * Return the running `onde` semver when executing under `onde`, or `null` under plain Node.
 * (`process.version` under Node is Node's version, not onde's.)
 */
export function detectOndeVersion(): string | null {
  const host = (globalThis as { __ln_host?: { version?: unknown } }).__ln_host;
  if (typeof host === "object" && host !== null && typeof host.version === "string") {
    const cleaned = host.version.replace(/^v/, "");
    return valid(cleaned);
  }
  return null;
}

export interface ValidateOptions {
  /** When set, a native `target` must match this host triple. */
  hostTarget?: SdkTarget;
  /** When set (and `ignoreEngines` is not true), `engines.onde` must accept this version. */
  runtimeVersion?: string | null;
  /** Skip `engines.onde` enforcement (still validates range syntax). */
  ignoreEngines?: boolean;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function normalizeRelativePath(value: unknown, label: string): string {
  if (typeof value !== "string" || value.length === 0) {
    throw new PluginError("ERR_PLUGIN_MANIFEST", `${label} must be a non-empty relative path`);
  }
  const normalized = value.replace(/\\/g, "/").replace(/^\.\//, "");
  if (normalized.startsWith("/") || normalized.split("/").some((p) => p === "" || p === "." || p === "..")) {
    throw new PluginError("ERR_PLUGIN_MANIFEST", `${label} must be a safe relative path: ${value}`);
  }
  return normalized;
}

/**
 * Validate `onde.plugin.json` against sibling `package.json`, the archive's file list, and
 * optional host/runtime constraints.
 */
export function validatePluginManifest(
  rawManifest: unknown,
  rawPkg: unknown,
  filePaths: readonly string[],
  options: ValidateOptions = {},
): PluginManifest {
  if (!isPlainObject(rawManifest)) {
    throw new PluginError("ERR_PLUGIN_MANIFEST", "onde.plugin.json must be a JSON object");
  }

  if (rawManifest["format"] !== "onde-plugin/1") {
    throw new PluginError(
      "ERR_PLUGIN_FORMAT",
      `unsupported plugin manifest format: ${JSON.stringify(rawManifest["format"])} (expected "onde-plugin/1")`,
    );
  }

  const name = rawManifest["name"];
  if (typeof name !== "string" || !isValidPluginName(name)) {
    throw new PluginError(
      "ERR_PLUGIN_MANIFEST",
      `invalid plugin name in onde.plugin.json: ${JSON.stringify(name)}`,
    );
  }

  const version = rawManifest["version"];
  if (typeof version !== "string" || valid(version) === null) {
    throw new PluginError(
      "ERR_PLUGIN_MANIFEST",
      `invalid semver version in onde.plugin.json: ${JSON.stringify(version)}`,
    );
  }

  if (!isPlainObject(rawPkg)) {
    throw new PluginError("ERR_PLUGIN_MANIFEST", "plugin must contain a valid package.json object");
  }
  if (rawPkg["name"] !== name) {
    throw new PluginError(
      "ERR_PLUGIN_MANIFEST",
      `onde.plugin.json name (${JSON.stringify(name)}) disagrees with package.json name (${JSON.stringify(rawPkg["name"])})`,
    );
  }
  if (rawPkg["version"] !== version) {
    throw new PluginError(
      "ERR_PLUGIN_MANIFEST",
      `onde.plugin.json version (${JSON.stringify(version)}) disagrees with package.json version (${JSON.stringify(rawPkg["version"])})`,
    );
  }

  const rawTarget = rawManifest["target"];
  if (typeof rawTarget !== "string" || (rawTarget !== "any" && !SDK_TARGET_SET.has(rawTarget))) {
    throw new PluginError(
      "ERR_PLUGIN_TARGET",
      `unknown plugin target ${JSON.stringify(rawTarget)}; expected one of the 8 SDK triples or "any"`,
    );
  }
  const target = rawTarget as PluginTarget;

  const fileSet = new Set(filePaths);
  let artifacts: PluginManifest["artifacts"];
  if (rawManifest["artifacts"] !== undefined) {
    if (!isPlainObject(rawManifest["artifacts"])) {
      throw new PluginError("ERR_PLUGIN_MANIFEST", "artifacts must be an object");
    }
    artifacts = {};
    const rawNative = rawManifest["artifacts"]["native"];
    if (rawNative !== undefined) {
      if (!isPlainObject(rawNative)) {
        throw new PluginError("ERR_PLUGIN_MANIFEST", "artifacts.native must be an object");
      }
      const dylib = normalizeRelativePath(rawNative["dylib"], "artifacts.native.dylib");
      if (!fileSet.has(dylib)) {
        throw new PluginError(
          "ERR_PLUGIN_MANIFEST",
          `declared artifacts.native.dylib is missing from plugin files: ${dylib}`,
        );
      }
      artifacts.native = { dylib };
    }
    const rawWasm = rawManifest["artifacts"]["wasm"];
    if (rawWasm !== undefined) {
      if (!isPlainObject(rawWasm)) {
        throw new PluginError("ERR_PLUGIN_MANIFEST", "artifacts.wasm must be an object");
      }
      const modulePath = normalizeRelativePath(rawWasm["module"], "artifacts.wasm.module");
      if (!fileSet.has(modulePath)) {
        throw new PluginError(
          "ERR_PLUGIN_MANIFEST",
          `declared artifacts.wasm.module is missing from plugin files: ${modulePath}`,
        );
      }
      artifacts.wasm = { module: modulePath };
    }
  }

  // `"any"` is strictly forbidden when the plugin bundles a native shared library.
  if (target === "any") {
    if (artifacts?.native !== undefined) {
      throw new PluginError(
        "ERR_PLUGIN_TARGET",
        `target "any" is not allowed when artifacts.native is declared (${artifacts.native.dylib})`,
      );
    }
    const bundledNative = filePaths.find(hasNativeBinaryExtension);
    if (bundledNative !== undefined) {
      throw new PluginError(
        "ERR_PLUGIN_TARGET",
        `target "any" is not allowed when the package contains a native binary (${bundledNative})`,
      );
    }
  } else if (options.hostTarget !== undefined && target !== options.hostTarget) {
    throw new PluginError(
      "ERR_PLUGIN_TARGET",
      `plugin ${name}@${version} targets ${target}, but this host is ${options.hostTarget}`,
    );
  }

  let engines: PluginManifest["engines"];
  if (rawManifest["engines"] !== undefined) {
    if (!isPlainObject(rawManifest["engines"])) {
      throw new PluginError("ERR_PLUGIN_MANIFEST", "engines must be an object");
    }
    const ondeRange = rawManifest["engines"]["onde"];
    if (ondeRange !== undefined) {
      if (typeof ondeRange !== "string" || validRange(ondeRange) === null) {
        throw new PluginError(
          "ERR_PLUGIN_MANIFEST",
          `invalid engines.onde semver range: ${JSON.stringify(ondeRange)}`,
        );
      }
      engines = { onde: ondeRange };
      if (
        !options.ignoreEngines &&
        options.runtimeVersion !== undefined &&
        options.runtimeVersion !== null &&
        !satisfies(options.runtimeVersion, ondeRange)
      ) {
        throw new PluginError(
          "ERR_PLUGIN_ENGINE",
          `plugin ${name}@${version} requires onde ${ondeRange}, but this runtime is ${options.runtimeVersion}`,
        );
      }
    }
  }

  const manifest: PluginManifest = {
    format: "onde-plugin/1",
    name,
    version,
    target,
  };
  if (engines !== undefined) manifest.engines = engines;
  if (artifacts !== undefined && (artifacts.native !== undefined || artifacts.wasm !== undefined)) {
    manifest.artifacts = artifacts;
  }
  return manifest;
}
