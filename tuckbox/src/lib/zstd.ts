/**
 * Runtime-agnostic synchronous zstd adapter for `.tar.zst` plugin archives (ADR-0012).
 *
 * - Under `onde`: calls `require("onde:zstd")`.
 * - Under Node (22.15+ / 26): calls `node:zlib`'s `zstdCompressSync` / `zstdDecompressSync`.
 *
 * Keeping the runtime branch in this single module preserves tuckbox's dual-runtime Node/onde
 * oracle harness (`test/run.js`).
 */

import * as zlib from "node:zlib";

interface OndeZstd {
  compress(input: Buffer, options?: { level?: number }): Buffer;
  decompress(input: Buffer, options?: { maxOutputLength?: number }): Buffer;
}

interface NodeZlibZstd {
  zstdCompressSync?: (input: Buffer, options?: { params?: Record<number, number> }) => Buffer;
  zstdDecompressSync?: (input: Buffer, options?: { maxOutputLength?: number }) => Buffer;
  constants?: { ZSTD_c_compressionLevel?: number };
}

const DEFAULT_LEVEL = 3;
const DEFAULT_MAX_OUTPUT = 256 * 1024 * 1024;

let cachedOndeZstd: OndeZstd | null | undefined;

function getOndeZstd(): OndeZstd | null {
  if (cachedOndeZstd !== undefined) return cachedOndeZstd;
  const isOnde =
    typeof (globalThis as { __ln_host?: unknown }).__ln_host === "object" &&
    (globalThis as { __ln_host?: unknown }).__ln_host !== null;
  if (!isOnde) {
    cachedOndeZstd = null;
    return null;
  }
  // Dynamic require so TypeScript / Node never tries to resolve `onde:zstd` statically.
  const specifier = "onde:zstd";
  cachedOndeZstd = require(specifier) as OndeZstd;
  return cachedOndeZstd;
}

export function zstdCompress(data: Buffer, level: number = DEFAULT_LEVEL): Buffer {
  const ondeZstd = getOndeZstd();
  if (ondeZstd !== null) {
    return ondeZstd.compress(data, { level });
  }
  const nodeZlib = zlib as unknown as NodeZlibZstd;
  if (typeof nodeZlib.zstdCompressSync !== "function") {
    throw new Error("zstd compression requires onde:zstd or Node >= 22.15 with zlib.zstdCompressSync");
  }
  const levelKey = nodeZlib.constants?.ZSTD_c_compressionLevel;
  const options = levelKey !== undefined ? { params: { [levelKey]: level } } : undefined;
  return nodeZlib.zstdCompressSync(data, options);
}

export function zstdDecompress(
  data: Buffer,
  maxOutputLength: number = DEFAULT_MAX_OUTPUT,
): Buffer {
  const ondeZstd = getOndeZstd();
  if (ondeZstd !== null) {
    return ondeZstd.decompress(data, { maxOutputLength });
  }
  const nodeZlib = zlib as unknown as NodeZlibZstd;
  if (typeof nodeZlib.zstdDecompressSync !== "function") {
    throw new Error(
      "zstd decompression requires onde:zstd or Node >= 22.15 with zlib.zstdDecompressSync",
    );
  }
  const options = maxOutputLength > 0 ? { maxOutputLength } : undefined;
  return nodeZlib.zstdDecompressSync(data, options);
}
