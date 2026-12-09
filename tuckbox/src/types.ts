/**
 * Shared shapes for tuckbox.
 *
 * These are the npm registry's wire types (abbreviated packument), not a general model of
 * package.json: tuckbox reads exactly the fields it acts on and ignores the rest.
 */

/** One published version, as it appears in an abbreviated packument. */
export interface PackumentVersion {
  name: string;
  version: string;
  dependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
  /** Set when the package needs a build step; tuckbox refuses rather than half-installing. */
  gypfile?: boolean;
  scripts?: Record<string, string>;
  os?: string[];
  cpu?: string[];
  dist: {
    tarball: string;
    /** `sha512-<base64>`; the preferred integrity value. */
    integrity?: string;
    /** Legacy sha1 hex, used only when `integrity` is absent. */
    shasum?: string;
  };
}

/** The abbreviated packument (`application/vnd.npm.install-v1+json`). */
export interface Packument {
  name: string;
  "dist-tags": Record<string, string>;
  versions: Record<string, PackumentVersion>;
}

/** One installed package, keyed in the lockfile by its install path. */
export interface LockEntry {
  name: string;
  version: string;
  /** Absolute tarball URL, so `ci` never asks the registry to resolve a range. */
  resolved: string;
  /** `sha512-<base64>` or `sha1-<base64>`; verified before the tarball is unpacked. */
  integrity: string;
  /** The dependency ranges this version declared, for `ci` consistency checks. */
  dependencies: Record<string, string>;
  /** True when the package was reached through `devDependencies` at the root. */
  dev?: boolean;
}

/** `tuckbox.lock.json`, version 1. Keyed by install path (`node_modules/a/node_modules/b`). */
export interface Lockfile {
  lockfileVersion: 1;
  name?: string;
  version?: string;
  packages: Record<string, LockEntry>;
}

/** An entry read out of a tar stream. */
export interface TarEntry {
  /** Path inside the archive, normalized with `/` and stripped of any `package/` prefix. */
  path: string;
  type: "file" | "dir" | "symlink" | "hardlink";
  /** Unix mode bits as stored (0o644, 0o755, ...). */
  mode: number;
  /** File contents for `file`; `null` for every other type. */
  data: Buffer | null;
  /** Link target for `symlink`/`hardlink`; empty otherwise. */
  linkname: string;
}

/** Where a resolution placed one package. */
export interface Placement {
  /** Install path relative to the project root, e.g. `node_modules/debug`. */
  path: string;
  entry: LockEntry;
}

/** Input file entry for deterministic POSIX ustar packing. */
export interface TarPackEntry {
  /** Relative POSIX path inside the archive (e.g. `onde.plugin.json`, `lib/libgeo.dylib`). */
  path: string;
  /** Raw file contents. */
  data: Buffer;
  /** Unix permission bits (defaults to `0o644`). */
  mode?: number;
}

/** The 8 SDK Rust target triples recognized by `onde.plugin.json` (ADR-0012 §4.1). */
export type SdkTarget =
  | "aarch64-apple-darwin"
  | "x86_64-apple-darwin"
  | "aarch64-unknown-linux-gnu"
  | "x86_64-unknown-linux-gnu"
  | "aarch64-unknown-linux-musl"
  | "x86_64-unknown-linux-musl"
  | "x86_64-pc-windows-msvc"
  | "aarch64-pc-windows-msvc";

/** Allowed values of `onde.plugin.json`'s `target` field. */
export type PluginTarget = SdkTarget | "any";

/** `onde.plugin.json` manifest inside a plugin directory / `.tar.zst` archive. */
export interface PluginManifest {
  format: "onde-plugin/1";
  name: string;
  version: string;
  target: PluginTarget;
  engines?: {
    onde?: string;
  };
  artifacts?: {
    native?: { dylib: string };
    wasm?: { module: string };
  };
}

/** One entry in `onde.plugins.json` (Phase 1 local archive declaration). */
export interface PluginSetEntry {
  /** Relative or absolute path to the `.tar.zst` archive. */
  source: string;
}

/** `onde.plugins.json` — human-edited project plugin declaration (ADR-0012 §3.4). */
export interface PluginSet {
  format: "onde-plugin-set/1";
  plugins: Record<string, PluginSetEntry>;
}

/** One locked plugin in `onde.plugins.lock`. */
export interface PluginLockEntry {
  id: string;
  version: string;
  target: PluginTarget;
  /** Install directory relative to the project root (e.g. `plugins/@acme/geo`). */
  dir: string;
  /** Source archive path as declared in `onde.plugins.json`. */
  source: string;
  /** Byte length of the `.tar.zst` archive. */
  size: number;
  /** Lowercase hex SHA-256 of the `.tar.zst` archive. */
  sha256: string;
  /** Sorted map of relative POSIX file path -> lowercase hex SHA-256. */
  files: Record<string, string>;
}

/** `onde.plugins.lock` — generated plugin lockfile with per-file integrity (ADR-0012 §3.4). */
export interface PluginLock {
  format: "onde-plugin-lock/1";
  plugins: PluginLockEntry[];
}
