/**
 * The library surface, for tests and for embedding. The CLI lives in `cli.ts`.
 */

export * from "./types";
export * as semver from "./lib/semver";
export * as tar from "./lib/tar";
export * as store from "./lib/store";
export * as registry from "./lib/registry";
export * as lockfile from "./lib/lockfile";
export * as manifest from "./lib/manifest";
export * as zstd from "./lib/zstd";
export * as pluginManifest from "./lib/plugin-manifest";
export * as pluginLock from "./lib/plugin-lock";
export * as pluginStore from "./lib/plugin-store";
export * as pluginCommands from "./plugin-commands";
export { resolve } from "./lib/resolve";
