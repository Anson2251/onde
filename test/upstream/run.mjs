// Upstream Node compatibility sweep for onde.
//
// Fetches and verifies the pinned Node source, installs the two internal shims,
// selects cases from Node's `.status` files plus the local ledger, runs each
// case with the pinned Node as a lazy oracle, and writes results.jsonl,
// summary.md and triage.md under target/sweep/.
//
// This file is deliberately dependency-free: only Node built-ins and the
// system `tar` (for .tar.xz, which Node cannot decompress itself).

import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "../..");
const NODE_SRC = path.join(ROOT, "target/sweep/node-src");
const SWEEP = path.join(ROOT, "target/sweep");
const TMP_ROOT = path.join(SWEEP, "tmp");
const GUARD_PATH = path.join(HERE, "guard.txt");
const COMPAT_PATH = path.join(ROOT, "docs/compat.md");

const SUITES = {
  parallel: "test/parallel",
  sequential: "test/sequential",
  "es-module": "test/es-module",
};
const SUITE_ORDER = ["parallel", "sequential", "es-module"];
const CASE_RE = /\.(?:js|mjs|cjs)$/;
const DEFAULT_CASE_TIMEOUT_MS = 60_000;
let caseTimeoutMs = DEFAULT_CASE_TIMEOUT_MS;
const KILL_GRACE_MS = 5_000;
const OUTPUT_CAP = 1 << 20;

const STATUSES = [
  "pass",
  "skip-test",
  "skip-ledger",
  "skip-flag",
  "skip-internals",
  "fail",
  "timeout",
  "harness",
];
const LEDGER_CLASSES = ["unsupported", "platform", "gap", "divergence", "flaky"];

// A flag is either passed to the runtime, dropped, or excludes the case.
// `value` means the flag may consume the following argv token.
const PASS_FLAGS = new Map([
  ["--max-old-space-size", true],
  ["--async-stack-traces", false],
  ["--permission", false],
  ["--allow-fs-read", true],
  ["--allow-fs-write", true],
  ["--allow-net-connect", true],
  ["--allow-net-listen", true],
  ["--allow-net-resolve", true],
  ["--allow-env", true],
  ["--allow-worker", false],
  ["--allow-ffi", false],
  ["--trace-gc", false],
  ["--test", false],
]);

const IGNORE_FLAGS = new Map([
  // Only flags whose absence cannot change what a test observes: warning and source-map
  // presentation, and switches for features onde does not have at all.
  ["--no-warnings", false],
  ["--pending-deprecation", false],
  ["--enable-source-maps", false],
  ["--trace-warnings", false],
  ["--no-deprecation", false],
  ["--trace-deprecation", false],
  ["--no-addons", false],
  ["--no-experimental-websocket", false],
  ["--no-strip-types", false],
  ["--no-experimental-require-module", false],
]);

const EXCLUDE_FLAGS = new Map([
  ["--expose-internals", false],
  ["--expose-gc", false],
  ["--expose_gc", false],
  ["--expose_externalize_string", false],
  ["--allow-natives-syntax", false],
  ["--allow_natives_syntax", false],
  ["--abort-on-uncaught-exception", false],
  ["--allow-inspector", false],
  ["--allow-wasi", false],
  ["--allow-openssl-store", false],
  ["--allow-net", false],
  ["--allow-addons", false],
  ["--permission-audit", false],
  ["--experimental-loader", true],
  ["--experimental-vm-modules", false],
  ["--experimental-vfs", false],
  ["--experimental-stream-iter", false],
  ["--experimental-bench", false],
  ["--experimental-require-module", false],
  ["--experimental-sqlite", false],
  ["--test-only", false],
  ["--test-isolation", true],
  ["--test-udp-no-try-send", false],
  ["--require", true],
  ["--import", true],
  ["--loader", true],
  ["--conditions", true],
  ["-C", true],
  ["--input-type", true],
  ["--env-file", true],
  ["--js-defer-import-eval", false],
  ["--js-source-phase-imports", false],
  ["--js-immutable-arraybuffer", false],
  ["--enable-sharedarraybuffer-per-context", false],
  ["--disallow-code-generation-from-strings", false],
  ["--debug-arraybuffer-allocations", false],
  ["--frozen-intrinsics", false],
  ["--disable-proto", true],
  // Node grants child spawns wholesale; onde names each command (`--allow-child-process=<cmd>`),
  // so Node's boolean flag cannot be mapped.
  ["--allow-child-process", false],
  // Flags that change what a case observes. Dropping them would make a pass meaningless, so the
  // case is excluded instead: rejection policy and exit behaviour, DNS ordering, TLS version
  // bounds and CA sources, resolution semantics, V8 GC/tuning, and Node's async-context model.
  ["--unhandled-rejections", true],
  ["--throw-deprecation", false],
  ["--dns-result-order", true],
  ["--tls-min-v1.0", false],
  ["--tls-min-v1.1", false],
  ["--tls-min-v1.2", false],
  ["--tls-min-v1.3", false],
  ["--tls-max-v1.2", false],
  ["--tls-max-v1.3", false],
  ["--use-system-ca", false],
  ["--no-use-system-ca", false],
  ["--use-bundled-ca", false],
  ["--no-use-openssl-ca", false],
  ["--preserve-symlinks", false],
  ["--preserve-symlinks-main", false],
  ["--title", true],
  ["--async-context-frame", false],
  ["--no-async-context-frame", false],
  ["--force-async-hooks-checks", false],
  ["--no-force-async-hooks-checks", false],
  ["--jitless", false],
  ["--no-maglev", false],
  ["--noconcurrent_recompilation", false],
  ["--stress-compaction", false],
  ["--predictable-gc-schedule", false],
  ["--gc-interval", true],
  ["--v8-pool-size", true],
  ["--max-semi-space-size", true],
  ["--stack-size", true],
  ["--minor-ms", false],
  ["--no-node-snapshot", false],
  ["--disallow-code-generation-from-strings", false],
  ["--frozen-intrinsics", false],
  ["--harmony-import-attributes", false],
  ["--js-immutable-arraybuffer", false],
  ["--enable-sharedarraybuffer-per-context", false],
  ["--debug-arraybuffer-allocations", false],
  ["--zero-fill-buffers", false],
  ["--insecure-http-parser", false],
  ["--no-concurrent-array-buffer-sweeping", false],
  ["--network-family-autoselection-attempt-timeout", true],
  ["--no-network-family-autoselection", false],
]);

const EXCLUDE_PATTERNS = [
  /^--inspect(?:-|$)/,
  /^--experimental-/,
  /^--expose[-_]/,
  /^--heapsnapshot-/,
  /^--cpu-prof/,
  /^--heap-prof/,
  /^--report-/,
  /^--watch/,
  /^--openssl-/,
];

const USAGE = `Usage: node test/upstream/run.mjs [options]

  --onde PATH        onde binary (default: $ONDE or target/debug/onde)
  --jobs N           cases in flight, parallel suites only (default: 4)
  --suite NAME       parallel, sequential, es-module, or all (repeatable)
  --filter TEXT      case-path substring, or a * / ? glob
  --oracle           rerun failures under the pinned node
  --baseline FILE    previous results.jsonl to compare against
  --advisory         report gate violations without failing (lint and
                     harness errors still fail)
  --min-pass N       require at least N green cases
  --limit N          stop after N selected cases
  --timeout MS       per-case wall-clock bound (default: 60000)
  --report-dir DIR   output directory (default: target/sweep)
  --update           rewrite guard.txt from the cases that passed
  --dry-run          select and lint only; execute nothing
  -h, --help         show this help
`;

class HarnessError extends Error {}

function log(message) {
  console.log(message);
}

function fail(message) {
  throw new HarnessError(message);
}

// ---------------------------------------------------------------------------
// Arguments

function parseArgs(argv) {
  const opts = {
    onde: process.env.ONDE || "target/debug/onde",
    jobs: 4,
    suites: [],
    filter: null,
    oracle: false,
    baseline: null,
    advisory: false,
    minPass: null,
    limit: null,
    timeout: null,
    reportDir: "target/sweep",
    update: false,
    dryRun: false,
  };
  const booleanOptions = new Set(["--oracle", "--advisory", "--update", "--dry-run", "--help"]);
  const valueOptions = new Set([
    "--onde",
    "--jobs",
    "--suite",
    "--filter",
    "--baseline",
    "--min-pass",
    "--limit",
    "--timeout",
    "--report-dir",
  ]);

  for (let i = 0; i < argv.length; i += 1) {
    const raw = argv[i];
    const equals = raw.startsWith("--") ? raw.indexOf("=") : -1;
    const name = equals === -1 ? raw : raw.slice(0, equals);
    let inline = equals === -1 ? null : raw.slice(equals + 1);

    if (name === "-h" || name === "--help") {
      process.stdout.write(USAGE);
      process.exit(0);
    }
    if (booleanOptions.has(name)) {
      if (inline !== null) fail(`${name} does not take a value`);
      opts[name.slice(2).replace(/-([a-z])/g, (_, c) => c.toUpperCase())] = true;
      continue;
    }
    if (!valueOptions.has(name)) fail(`unknown option "${raw}"`);

    const takeValue = () => {
      if (inline !== null) {
        const result = inline;
        inline = null;
        return result;
      }
      i += 1;
      if (i >= argv.length) fail(`${name} requires a value`);
      return argv[i];
    };

    switch (name) {
      case "--onde":
        opts.onde = takeValue();
        break;
      case "--jobs":
        opts.jobs = parsePositiveInt("--jobs", takeValue());
        break;
      case "--suite": {
        const value = takeValue();
        for (const suite of value.split(",")) {
          if (suite === "all") opts.suites.push(...SUITE_ORDER);
          else if (!SUITES[suite]) fail(`unknown suite "${suite}"`);
          else opts.suites.push(suite);
        }
        break;
      }
      case "--filter":
        opts.filter = takeValue();
        break;
      case "--baseline":
        opts.baseline = takeValue();
        break;
      case "--min-pass":
        opts.minPass = parseNonNegativeInt("--min-pass", takeValue());
        break;
      case "--timeout":
        opts.timeout = parsePositiveInt("--timeout", takeValue());
        break;
      case "--limit":
        opts.limit = parsePositiveInt("--limit", takeValue());
        break;
      case "--report-dir":
        opts.reportDir = takeValue();
        break;
      default:
        fail(`unknown option "${raw}"`);
    }
  }

  if (opts.suites.length === 0) opts.suites = [...SUITE_ORDER];
  opts.suites = [...new Set(opts.suites)];
  opts.onde = path.resolve(process.cwd(), opts.onde);
  opts.reportDir = path.resolve(ROOT, opts.reportDir);
  return opts;
}

function parsePositiveInt(name, value) {
  const number = Number(value);
  if (!Number.isInteger(number) || number <= 0) fail(`${name} must be a positive integer`);
  return number;
}

function parseNonNegativeInt(name, value) {
  const number = Number(value);
  if (!Number.isInteger(number) || number < 0) fail(`${name} must be a non-negative integer`);
  return number;
}

// ---------------------------------------------------------------------------
// Lock, archive and extraction

function readLock() {
  let lock;
  try {
    lock = JSON.parse(fs.readFileSync(path.join(HERE, "node.lock"), "utf8"));
  } catch (error) {
    fail(`cannot read node.lock: ${error.message}`);
  }
  for (const key of ["version", "url", "sha256", "bytes", "paths"]) {
    if (!(key in lock)) fail(`node.lock is missing "${key}"`);
  }
  if (!Array.isArray(lock.paths) || lock.paths.length === 0) {
    fail("node.lock paths must be a non-empty array");
  }
  return lock;
}

async function sha256File(file) {
  return await new Promise((resolve, reject) => {
    const hash = createHash("sha256");
    const stream = fs.createReadStream(file);
    stream.on("data", (chunk) => hash.update(chunk));
    stream.on("end", () => resolve(hash.digest("hex")));
    stream.on("error", reject);
  });
}

async function downloadArchive(url, destination) {
  log(`fetch: ${url}`);
  const response = await fetch(url, { redirect: "follow" });
  if (!response.ok) fail(`download failed: HTTP ${response.status} for ${url}`);
  const body = Buffer.from(await response.arrayBuffer());
  const partial = `${destination}.part`;
  fs.writeFileSync(partial, body);
  fs.renameSync(partial, destination);
}

async function obtainArchive(lock) {
  const seeded = process.env.ONDE_NODE_TARBALL;
  const archive = seeded ? path.resolve(seeded) : path.join(SWEEP, `node-${lock.version}.tar.xz`);
  if (!fs.existsSync(archive)) {
    if (seeded) fail(`ONDE_NODE_TARBALL does not exist: ${archive}`);
    fs.mkdirSync(path.dirname(archive), { recursive: true });
    await downloadArchive(lock.url, archive);
  }
  const { size } = fs.statSync(archive);
  if (size !== lock.bytes) {
    fail(`archive size mismatch: expected ${lock.bytes}, got ${size} (${archive})`);
  }
  const actual = await sha256File(archive);
  if (actual !== lock.sha256) {
    fail(`archive sha256 mismatch: expected ${lock.sha256}, got ${actual} (${archive})`);
  }
  log(`fetch: verified ${path.relative(ROOT, archive)} (${size} bytes)`);
  return archive;
}

function extractedPath(lockPath) {
  const parts = lockPath.split("/");
  parts.shift();
  return parts.join("/");
}

function extractionIsCurrent(lock) {
  const stamp = path.join(NODE_SRC, ".onde-lock");
  if (!fs.existsSync(stamp)) return false;
  let value;
  try {
    value = fs.readFileSync(stamp, "utf8").trim();
  } catch {
    return false;
  }
  if (value !== lock.sha256) return false;
  return lock.paths.every((lockPath) =>
    fs.existsSync(path.join(NODE_SRC, extractedPath(lockPath))),
  );
}

function extractArchive(lock, archive) {
  fs.mkdirSync(SWEEP, { recursive: true });
  const staging = fs.mkdtempSync(path.join(SWEEP, ".extract-"));
  try {
    const args = ["-xJf", archive, "-C", staging, "--strip-components=1", ...lock.paths];
    const result = spawnSync("tar", args, { encoding: "utf8" });
    if (result.error) fail(`tar failed: ${result.error.message}`);
    if (result.status !== 0) {
      fail(`tar failed (${result.status}): ${(result.stderr || "").trim()}`);
    }
    for (const lockPath of lock.paths) {
      const relative = extractedPath(lockPath);
      if (!fs.existsSync(path.join(staging, relative))) {
        fail(`archive did not provide ${lockPath}`);
      }
    }
    fs.rmSync(NODE_SRC, { recursive: true, force: true });
    fs.renameSync(staging, NODE_SRC);
  } catch (error) {
    fs.rmSync(staging, { recursive: true, force: true });
    throw error;
  }
  fs.writeFileSync(path.join(NODE_SRC, ".onde-lock"), `${lock.sha256}\n`);
  log(`fetch: extracted ${lock.version} into target/sweep/node-src`);
}

function ensureOracleVersion(lock) {
  const result = spawnSync("node", ["--version"], { encoding: "utf8" });
  if (result.error) fail(`cannot run node: ${result.error.message}`);
  const version = (result.stdout || "").trim();
  if (version !== lock.version) {
    fail(`oracle version mismatch: lock is ${lock.version}, node is ${version || "<unknown>"}`);
  }
  return version;
}

// The single upstream adaptation. Node 26's test/common/index.js references
// the bare global `fetch`; onde does not implement fetch yet. Patch only that
// exact expression and report it as an adaptation.
function adaptCommon() {
  const adaptations = [];
  const file = path.join(NODE_SRC, "test/common/index.js");
  if (!fs.existsSync(file)) fail(`missing ${path.relative(ROOT, file)}`);
  const before = "  structuredClone,\n  fetch,\n]);";
  const after = "  structuredClone,\n  ...(typeof fetch === 'function' ? [fetch] : []),\n]);";
  let text = fs.readFileSync(file, "utf8");
  if (text.includes(after)) {
    adaptations.push("common-fetch");
    return adaptations;
  }
  const occurrences = text.split(before).length - 1;
  if (occurrences !== 1) {
    fail(
      "common-fetch adaptation failed: expected exactly one `structuredClone, fetch` " +
        `list in ${path.relative(ROOT, file)} (found ${occurrences})`,
    );
  }
  text = text.replace(before, after);
  fs.writeFileSync(file, text);
  adaptations.push("common-fetch");
  log("adapt: patched test/common/index.js for missing fetch");
  return adaptations;
}

function installShims() {
  const source = path.join(HERE, "shims");
  const destination = path.join(NODE_SRC, "test/node_modules");
  for (const shim of ["internal/test/binding.js", "internal/tty.js"]) {
    if (!fs.existsSync(path.join(source, shim))) fail(`missing shim test/upstream/shims/${shim}`);
  }
  fs.mkdirSync(destination, { recursive: true });
  for (const entry of fs.readdirSync(source)) {
    fs.cpSync(path.join(source, entry), path.join(destination, entry), {
      recursive: true,
      force: true,
    });
  }
}

// ---------------------------------------------------------------------------
// Node status files

function tokenizeCondition(expression, where) {
  const tokens = [];
  let i = 0;
  while (i < expression.length) {
    const char = expression[i];
    if (/\s/.test(char)) {
      i += 1;
      continue;
    }
    if (char === "$") {
      let end = i + 1;
      while (end < expression.length && /[A-Za-z0-9_]/.test(expression[end])) end += 1;
      if (end === i + 1) fail(`malformed status condition at ${where}: ${expression}`);
      tokens.push({ kind: "variable", name: expression.slice(i + 1, end) });
      i = end;
      continue;
    }
    if (/[A-Za-z0-9_]/.test(char)) {
      let end = i;
      while (end < expression.length && /[A-Za-z0-9_]/.test(expression[end])) end += 1;
      tokens.push({ kind: "identifier", name: expression.slice(i, end) });
      i = end;
      continue;
    }
    const pair = expression.slice(i, i + 2);
    if (pair === "&&" || pair === "||" || pair === "==" || pair === "!=") {
      tokens.push({ kind: "operator", value: pair });
      i += 2;
      continue;
    }
    if (char === "(" || char === ")" || char === ",") {
      tokens.push({ kind: "punctuation", value: char });
      i += 1;
      continue;
    }
    fail(`malformed status condition at ${where}: ${expression}`);
  }
  return tokens;
}

function evaluateCondition(expression, environment, where) {
  const tokens = tokenizeCondition(expression, where);
  let index = 0;
  const peek = () => tokens[index];
  const take = () => tokens[index++];

  const parseAtom = () => {
    const token = take();
    if (!token) fail(`malformed status condition at ${where}: ${expression}`);
    if (token.kind === "punctuation" && token.value === "(") {
      const value = parseOr();
      const close = take();
      if (!close || close.kind !== "punctuation" || close.value !== ")") {
        fail(`malformed status condition at ${where}: ${expression}`);
      }
      return value;
    }
    if (token.kind === "punctuation") {
      fail(`malformed status condition at ${where}: ${expression}`);
    }
    if (token.kind === "variable") {
      return environment[token.name];
    }
    if (token.name === "true") return true;
    if (token.name === "false") return false;
    return token.name;
  };

  const parseComparison = () => {
    let left = parseAtom();
    while (
      peek() &&
      peek().kind === "operator" &&
      (peek().value === "==" || peek().value === "!=")
    ) {
      const operator = take().value;
      const right = parseAtom();
      const equal = String(left) === String(right);
      left = operator === "==" ? equal : !equal;
    }
    return left;
  };

  const parseAnd = () => {
    let left = parseComparison();
    while (peek() && peek().kind === "operator" && peek().value === "&&") {
      take();
      const right = parseComparison();
      left = Boolean(left) && Boolean(right);
    }
    return left;
  };

  const parseOr = () => {
    let left = parseAnd();
    while (
      peek() &&
      peek().kind === "operator" &&
      (peek().value === "||" || peek().value === ",")
    ) {
      take();
      const right = parseAnd();
      left = Boolean(left) || Boolean(right);
    }
    return left;
  };

  const result = parseOr();
  if (index !== tokens.length) fail(`malformed status condition at ${where}: ${expression}`);
  return Boolean(result);
}

function statusEnvironment() {
  return {
    system: process.platform === "darwin" ? "macos" : process.platform,
    arch: process.arch,
    mode: process.env.ONDE_SWEEP_MODE || "release",
    type: "release",
  };
}

function compileStatusPattern(part) {
  let expression = "^";
  for (const char of part) {
    if (char === "*") expression += ".*";
    else expression += char.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&");
  }
  return new RegExp(`${expression}$`);
}

function readStatusFile(file, sections) {
  const environment = statusEnvironment();
  let current = { enabled: true, rules: [] };
  sections.push(current);
  let prefix = [];
  const lines = fs.readFileSync(file, "utf8").split(/\r?\n/);
  for (let number = 0; number < lines.length; number += 1) {
    const line = lines[number];
    if (line.trim() === "" || line.trimStart().startsWith("#")) continue;
    const where = `${path.relative(ROOT, file)}:${number + 1}`;
    if (line.trimStart().startsWith("prefix ")) {
      prefix = line.trim().slice("prefix ".length).trim().split("/").filter(Boolean);
      continue;
    }
    if (line.trimStart().startsWith("def ")) continue;
    const header = /^\s*\[([^\]]*)\]/.exec(line);
    if (header) {
      current = {
        enabled: evaluateCondition(header[1].trim(), environment, where),
        rules: [],
      };
      sections.push(current);
      continue;
    }
    const rule = /^\s*([^:]+?)\s*:\s*(.+?)\s*$/.exec(line);
    if (!rule) fail(`malformed status line at ${where}`);
    const parts = [...prefix, ...rule[1].trim().split("/").filter(Boolean)];
    const outcomes = rule[2]
      .split(",")
      .map((outcome) => outcome.trim())
      .filter(Boolean);
    current.rules.push({
      patterns: parts.map(compileStatusPattern),
      outcomes,
    });
  }
}

function statusSections(suite) {
  if (!statusSectionCache.has(suite)) {
    const sections = [];
    const rootStatus = path.join(NODE_SRC, "test/root.status");
    if (fs.existsSync(rootStatus)) readStatusFile(rootStatus, sections);
    const suiteStatus = path.join(NODE_SRC, `${SUITES[suite]}/${suite}.status`);
    if (fs.existsSync(suiteStatus)) readStatusFile(suiteStatus, sections);
    statusSectionCache.set(suite, sections);
  }
  return statusSectionCache.get(suite);
}

const statusSectionCache = new Map();

function statusForCase(suite, casePath) {
  const sections = statusSections(suite);
  const segments = casePath
    .replace(/^test\//, "")
    .replace(CASE_RE, "")
    .split("/");
  let skip = false;
  let flaky = false;
  for (const section of sections) {
    if (!section.enabled) continue;
    for (const rule of section.rules) {
      if (rule.patterns.length > segments.length) continue;
      let matches = true;
      for (let i = 0; i < rule.patterns.length; i += 1) {
        if (!rule.patterns[i].test(segments[i])) {
          matches = false;
          break;
        }
      }
      if (!matches) continue;
      for (const outcome of rule.outcomes) {
        if (outcome === "SKIP") skip = true;
        if (outcome === "FLAKY") flaky = true;
      }
    }
  }
  return { skip, flaky };
}

// ---------------------------------------------------------------------------
// Ledger

function loadLedgers() {
  const ledgers = {};
  for (const suite of SUITE_ORDER) {
    const file = path.join(HERE, "status", `${suite}.json`);
    let parsed;
    try {
      parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    } catch (error) {
      fail(`cannot read ${path.relative(ROOT, file)}: ${error.message}`);
    }
    if (!Array.isArray(parsed)) fail(`${path.relative(ROOT, file)} must be a JSON array`);
    ledgers[suite] = parsed.map((entry, index) => ({
      ...entry,
      file: path.relative(ROOT, file),
      index,
    }));
  }
  return ledgers;
}

function globToRegExp(glob) {
  let expression = "^";
  for (const char of glob) {
    if (char === "*") expression += ".*";
    else if (char === "?") expression += ".";
    else expression += char.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&");
  }
  return new RegExp(`${expression}$`);
}

function lintLedgers(ledgers, casesBySuite) {
  const errors = [];
  let compat = "";
  try {
    compat = fs.readFileSync(COMPAT_PATH, "utf8");
  } catch (error) {
    errors.push(`cannot read docs/compat.md: ${error.message}`);
  }
  for (const suite of SUITE_ORDER) {
    const cases = casesBySuite[suite];
    for (const entry of ledgers[suite]) {
      const label = `${entry.file} entry ${entry.index + 1}`;
      if (typeof entry.glob !== "string" || entry.glob.trim() === "") {
        errors.push(`${label}: missing "glob"`);
        continue;
      }
      if (!LEDGER_CLASSES.includes(entry.class)) {
        errors.push(`${label}: unknown class "${entry.class}"`);
      }
      if (typeof entry.reason !== "string" || entry.reason.trim() === "") {
        errors.push(`${label}: missing "reason"`);
      }
      if (entry.class === "harness") {
        errors.push(`${label}: "harness" is never a ledger class`);
      }
      if (entry.class === "unsupported" || entry.class === "divergence") {
        if (typeof entry.ref !== "string" || entry.ref.trim() === "") {
          errors.push(`${label}: ${entry.class} needs a "ref"`);
        }
      }
      if (entry.class === "divergence") {
        if (typeof entry.ref !== "string" || !/^D\d+$/.test(entry.ref)) {
          errors.push(`${label}: divergence ref must look like D6, got "${entry.ref}"`);
        } else if (!new RegExp(`\\|\\s*${entry.ref}\\s*\\|`).test(compat)) {
          errors.push(`${label}: ${entry.ref} is not in docs/compat.md`);
        }
      }
      const matcher = globToRegExp(entry.glob);
      const matches = cases.filter((casePath) => matcher.test(casePath));
      if (matches.length === 0) {
        errors.push(`${label}: glob "${entry.glob}" matches no case`);
      }
      entry.matcher = matcher;
    }
  }
  return errors;
}

function ledgerForCase(ledgers, suite, casePath) {
  const matches = ledgers[suite].filter((entry) => entry.matcher.test(casePath));
  return {
    exclusion: matches.find((entry) => entry.class === "unsupported" || entry.class === "platform"),
    annotation: matches.find(
      (entry) => entry.class === "gap" || entry.class === "divergence" || entry.class === "flaky",
    ),
  };
}

// ---------------------------------------------------------------------------
// Selecting cases and mapping flags

function listCases() {
  const cases = {};
  for (const suite of SUITE_ORDER) {
    const directory = path.join(NODE_SRC, SUITES[suite]);
    if (!fs.existsSync(directory)) fail(`missing suite directory ${SUITES[suite]}`);
    cases[suite] = fs
      .readdirSync(directory, { withFileTypes: true })
      .filter((entry) => entry.isFile() && CASE_RE.test(entry.name))
      .map((entry) => `${SUITES[suite]}/${entry.name}`)
      .sort();
  }
  return cases;
}

function matchesFilter(casePath, filter) {
  if (!filter) return true;
  if (filter.includes("*") || filter.includes("?")) {
    return globToRegExp(filter).test(casePath);
  }
  return casePath.includes(filter);
}

function shellSplit(line) {
  const tokens = [];
  let current = "";
  let quote = null;
  let escaped = false;
  for (const char of line) {
    if (escaped) {
      current += char;
      escaped = false;
      continue;
    }
    if (char === "\\") {
      escaped = true;
      continue;
    }
    if (quote) {
      if (char === quote) quote = null;
      else current += char;
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      continue;
    }
    if (/\s/.test(char)) {
      if (current) {
        tokens.push(current);
        current = "";
      }
      continue;
    }
    current += char;
  }
  if (current) tokens.push(current);
  return tokens;
}

function flagsFromSource(source) {
  const tokens = [];
  for (const line of source.split(/\r?\n/)) {
    const match = /^\s*\/\/\s*Flags:\s*(.*?)\s*$/.exec(line);
    if (match) tokens.push(...shellSplit(match[1]));
  }
  return tokens;
}

function mapFlags(tokens, casePath) {
  const flags = [];
  const dropped = [];
  const excluded = [];
  for (let i = 0; i < tokens.length; i += 1) {
    const raw = tokens[i];
    const equals = raw.startsWith("--") ? raw.indexOf("=") : -1;
    const name = equals === -1 ? raw : raw.slice(0, equals);
    let action = null;
    let takesValue = false;
    if (PASS_FLAGS.has(name)) {
      action = "pass";
      takesValue = PASS_FLAGS.get(name);
    } else if (IGNORE_FLAGS.has(name)) {
      action = "ignore";
      takesValue = IGNORE_FLAGS.get(name);
    } else if (EXCLUDE_FLAGS.has(name)) {
      action = "exclude";
      takesValue = EXCLUDE_FLAGS.get(name);
    } else if (EXCLUDE_PATTERNS.some((pattern) => pattern.test(name))) {
      action = "exclude";
    }
    if (!action) fail(`${casePath}: unmapped flag "${raw}"`);
    let consumed = raw;
    if (takesValue && equals === -1) {
      if (i + 1 >= tokens.length) fail(`${casePath}: flag "${name}" needs a value`);
      consumed = tokens[++i];
    }
    if (action === "pass") {
      flags.push(raw);
      if (takesValue && equals === -1) flags.push(consumed);
    } else if (action === "ignore") {
      dropped.push(name);
    } else {
      excluded.push(raw);
    }
  }
  return { flags, dropped, excluded };
}

function importsNodeTest(source) {
  return /(?:require\s*\(\s*["']node:test["']\s*\)|from\s*["']node:test["'])/.test(source);
}

function newRecord(suite, casePath) {
  return {
    case: casePath,
    suite,
    status: null,
    flags: [],
    dropped: [],
    excluded: [],
    exit: null,
    ms: 0,
    oracle: null,
    signature: null,
    os: process.platform,
  };
}

function buildSelection(opts, ledgers, casesBySuite) {
  const records = [];
  const limit = opts.limit ?? Number.POSITIVE_INFINITY;
  for (const suite of opts.suites) {
    const cases = casesBySuite[suite];
    for (const casePath of cases) {
      if (!matchesFilter(casePath, opts.filter)) continue;
      const record = newRecord(suite, casePath);
      const upstream = statusForCase(suite, casePath);
      const { exclusion, annotation } = ledgerForCase(ledgers, suite, casePath);
      if (annotation) {
        record.ledger_class = annotation.class;
        record.ledger_ref = annotation.ref || null;
        record.ledger_reason = annotation.reason;
      }
      if (upstream.flaky) record.upstream_flaky = true;
      if (upstream.skip || exclusion) {
        record.status = "skip-ledger";
        record.reason = upstream.skip
          ? "upstream .status: SKIP"
          : `ledger ${exclusion.class}: ${exclusion.reason}`;
        if (exclusion) {
          record.ledger_class = exclusion.class;
          record.ledger_ref = exclusion.ref || null;
        }
        records.push(record);
      } else {
        let source;
        try {
          source = fs.readFileSync(path.join(NODE_SRC, casePath), "utf8");
        } catch (error) {
          // A case can chmod itself (test-fs-lchmod does) and die before restoring the mode. The
          // pinned tree ships every case readable, so restore that rather than fail the run.
          if (error.code === "EACCES") {
            try {
              fs.chmodSync(path.join(NODE_SRC, casePath), 0o644);
              source = fs.readFileSync(path.join(NODE_SRC, casePath), "utf8");
            } catch (retryError) {
              error = retryError;
            }
          }
          if (source === undefined) {
            record.status = "harness";
            record.reason = `cannot read case: ${error.message}`;
            record.signature = "harness: cannot read case";
            records.push(record);
            if (records.length >= limit) return records;
            continue;
          }
        }
        const mapped = mapFlags(flagsFromSource(source), casePath);
        record.flags = mapped.flags;
        record.dropped = mapped.dropped;
        record.excluded = mapped.excluded;
        record.node_test = importsNodeTest(source);
        if (mapped.excluded.length > 0) {
          record.status = "skip-flag";
          record.reason = `flag ${mapped.excluded.join(" ")}`;
        } else {
          record.status = "pending";
        }
        records.push(record);
      }
      if (records.length >= limit) return records;
    }
  }
  return records;
}

// ---------------------------------------------------------------------------
// Execution

function childEnvironment(suite, workerId, caseIndex) {
  const environment = { ...process.env };
  delete environment.NODE_OPTIONS;
  delete environment.NODE_TEST_CONTEXT;
  delete environment.TEST_THREAD_ID;
  delete environment.TEST_SERIAL_ID;
  environment.NODE_TEST_DIR = TMP_ROOT;
  environment.TMPDIR = TMP_ROOT;
  environment.NODE_TEST_KNOWN_GLOBALS = "0";
  if (suite === "sequential") environment.TEST_SERIAL_ID = String(caseIndex);
  else environment.TEST_THREAD_ID = String(workerId);
  return environment;
}

function runProcess(binary, args, environment) {
  return new Promise((resolve) => {
    const started = Date.now();
    const child = spawn(binary, args, {
      cwd: NODE_SRC,
      env: environment,
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let spawnError = null;
    let settled = false;
    let killTimer = null;

    const append = (current, chunk) => {
      if (current.length >= OUTPUT_CAP) return current;
      return current + chunk.toString().slice(0, OUTPUT_CAP - current.length);
    };
    child.stdout.on("data", (chunk) => {
      stdout = append(stdout, chunk);
    });
    child.stderr.on("data", (chunk) => {
      stderr = append(stderr, chunk);
    });
    child.on("error", (error) => {
      spawnError = error;
    });

    const timer = setTimeout(() => {
      timedOut = true;
      try {
        process.kill(-child.pid, "SIGTERM");
      } catch {
        child.kill("SIGTERM");
      }
      killTimer = setTimeout(() => {
        try {
          process.kill(-child.pid, "SIGKILL");
        } catch {
          child.kill("SIGKILL");
        }
      }, KILL_GRACE_MS);
    }, caseTimeoutMs);

    child.on("close", (code, signal) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (killTimer) clearTimeout(killTimer);
      resolve({
        exit: code,
        signal,
        stdout,
        stderr,
        ms: Date.now() - started,
        timedOut,
        spawnError,
      });
    });
  });
}

function firstLine(text) {
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed) return trimmed;
  }
  return null;
}

// onde's spec reporter prints a decorative "✖ path" line before the actual
// error, and Node's TAP/spec output has similar framing. Skip that framing so
// the cluster key is the failure itself, not the reporter.
function nextNonEmpty(lines, start) {
  for (let i = start; i < lines.length; i += 1) {
    if (lines[i].trim()) return i;
  }
  return -1;
}

function signatureLine(stderr, stdout) {
  for (const text of [stderr, stdout]) {
    const lines = text.split(/\r?\n/);
    for (let i = 0; i < lines.length; i += 1) {
      const trimmed = lines[i].trim();
      if (!trimmed) continue;
      if (/^[✖✔▶ℹ﹣]/.test(trimmed)) continue;
      if (/^(?:failing tests:|TAP version \d+)$/.test(trimmed)) continue;
      if (/^#\s*Subtest:/.test(trimmed)) continue;
      if (/^\^+$/.test(trimmed)) continue;
      if (/^(?:\.{0,2}\/|[A-Za-z]:\\)?[^\s:]+:\d+$/.test(trimmed)) {
        // A source location is followed by the offending source line and a
        // caret marker; skip all three so the error type is the signature.
        const code = nextNonEmpty(lines, i + 1);
        if (code !== -1 && /^\^+$/.test((lines[code + 1] || "").trim())) i = code + 1;
        continue;
      }
      return trimmed;
    }
  }
  return null;
}

function normalizeSignature(line) {
  if (!line) return null;
  let value = line;
  value = value.split(NODE_SRC + path.sep).join("");
  value = value.split(TMP_ROOT).join("<tmp>");
  value = value.split(ROOT + path.sep).join("");
  value = value.replace(/\b(?:localhost|127\.0\.0\.1|\[::1\]|0\.0\.0\.0):\d+\b/gi, "<host>:<port>");
  value = value.replace(/\b(?:\d{1,3}\.){3}\d{1,3}(?::\d+)?\b/g, "<ip>");
  value = value.replace(/(?:\/[\w.@%+~-]+){2,}/g, "<path>");
  value = value.replace(/\b0x[0-9a-f]+\b/gi, "<hex>");
  value = value.replace(/\b\d+(?:\.\d+)?(?:ms|µs|us|ns|s)?\b/g, "<n>");
  value = value.replace(/\s+/g, " ").trim();
  return value.slice(0, 240);
}

function skipReason(line) {
  const match = /#\s*SKIP(?:PED)?\s*:?\s*(.*)$/i.exec(line || "");
  return match && match[1] ? match[1].trim() : null;
}

function detectSkip(stdout, stderr) {
  const text = `${stdout}\n${stderr}`;
  const tap = /^1\.\.0\b(.*)$/m.exec(text);
  if (tap) return skipReason(tap[0]) || "1..0 (no tests ran)";
  const pass = /^ℹ\s+pass\s+(\d+)\s*$/m.exec(text);
  const skipped = /^ℹ\s+skipped\s+(\d+)\s*$/m.exec(text);
  const line = /^.*#\s*SKIP(?:PED)?\b.*$/im.exec(text);
  if (line && pass && skipped && Number(pass[1]) === 0 && Number(skipped[1]) > 0) {
    return skipReason(line[0]) || "test runner skipped all tests";
  }
  if (line && !pass) return skipReason(line[0]) || "skipped";
  return null;
}

function hasInternalsSignature(result) {
  return `${result.stdout}\n${result.stderr}`.includes("ERR_ONDE_NO_INTERNALS");
}

function classifyAttempt(result) {
  if (result.spawnError) {
    return {
      status: "harness",
      reason: `spawn failed: ${result.spawnError.message}`,
      signature: "harness: spawn failed",
    };
  }
  if (result.timedOut) {
    return {
      status: "timeout",
      signature:
        normalizeSignature(signatureLine(result.stderr, result.stdout)) ||
        `timeout after ${caseTimeoutMs / 1000}s`,
    };
  }
  const skip = detectSkip(result.stdout, result.stderr);
  if (result.exit === 0) {
    if (skip) return { status: "skip-test", reason: skip };
    return { status: "pass" };
  }
  if (hasInternalsSignature(result)) {
    return {
      status: "skip-internals",
      reason: "ERR_ONDE_NO_INTERNALS",
      signature: normalizeSignature(signatureLine(result.stderr, result.stdout)),
    };
  }
  const signature =
    normalizeSignature(signatureLine(result.stderr, result.stdout)) ||
    (result.signal ? `signal ${result.signal}` : `exit ${result.exit}`);
  return { status: "fail", signature };
}

function commandFor(binary, record) {
  const args = [...record.flags];
  if (record.node_test) args.push("--test");
  args.push(record.case);
  return { binary, args };
}

async function executeRecord(record, workerId, caseIndex, opts, oracleBinary) {
  const environment = childEnvironment(record.suite, workerId, caseIndex);
  const command = commandFor(opts.onde, record);
  const started = Date.now();
  let attempt = await runProcess(command.binary, command.args, environment);
  let outcome = classifyAttempt(attempt);
  let ms = Date.now() - started;

  if (outcome.status === "fail") {
    record.retried = true;
    const retry = await runProcess(command.binary, command.args, environment);
    const retryOutcome = classifyAttempt(retry);
    ms += Date.now() - started - ms;
    attempt = retry;
    if (retryOutcome.status === "pass") {
      outcome = { status: "pass", flaky: true };
    } else {
      outcome = { ...retryOutcome, retried: true };
    }
  }

  record.status = outcome.status;
  record.exit = attempt.exit;
  record.ms = ms;
  if (outcome.signature) record.signature = outcome.signature;
  if (outcome.reason) record.reason = outcome.reason;
  if (outcome.flaky) record.flaky = true;
  // Keep the head of the output for triage: the signature alone names the error, not the call.
  // Capped so a 5,000-case run does not turn the JSONL into hundreds of megabytes.
  if (outcome.status !== "pass") {
    if (attempt.stdout) record.stdout = attempt.stdout.slice(0, 4096);
    if (attempt.stderr) record.stderr = attempt.stderr.slice(0, 4096);
  }

  if (opts.oracle && (outcome.status === "fail" || outcome.status === "timeout")) {
    const oracleResult = await runProcess(oracleBinary, command.args, environment);
    const oracleSkip = detectSkip(oracleResult.stdout, oracleResult.stderr);
    const passed =
      !oracleResult.spawnError && !oracleResult.timedOut && oracleResult.exit === 0 && !oracleSkip;
    record.oracle = passed ? "pass" : "fail";
  }
  return record;
}

async function runPool(items, size, work) {
  let next = 0;
  const worker = async (workerId) => {
    while (true) {
      const index = next++;
      if (index >= items.length) return;
      await work(items[index], workerId, index);
    }
  };
  const workers = Array.from({ length: Math.min(size, items.length) }, (_, id) => worker(id + 1));
  await Promise.all(workers);
}

async function executeSelection(records, opts) {
  fs.mkdirSync(TMP_ROOT, { recursive: true });
  const oracleBinary = opts.oracle ? "node" : null;
  for (const suite of opts.suites) {
    const pending = records.filter(
      (record) => record.suite === suite && record.status === "pending",
    );
    if (pending.length === 0) continue;
    const jobs = suite === "sequential" ? 1 : opts.jobs;
    log(`run: ${suite} — ${pending.length} cases, jobs=${jobs}`);
    let done = 0;
    await runPool(pending, jobs, async (record, workerId, index) => {
      await executeRecord(record, workerId, index, opts, oracleBinary);
      done += 1;
      const extra = record.flaky ? " (flaky)" : "";
      log(`  [${done}/${pending.length}] ${record.status}${extra} ${record.case} (${record.ms}ms)`);
    });
  }
}

// ---------------------------------------------------------------------------
// Reporting and gate

function statusCounts(records) {
  const counts = Object.fromEntries(STATUSES.map((status) => [status, 0]));
  for (const record of records) counts[record.status] += 1;
  return counts;
}

function skippedCount(counts) {
  return (
    counts["skip-test"] + counts["skip-ledger"] + counts["skip-flag"] + counts["skip-internals"]
  );
}

function writeResults(reportDir, records) {
  fs.mkdirSync(reportDir, { recursive: true });
  const file = path.join(reportDir, "results.jsonl");
  const lines = records.map((record) => JSON.stringify(record));
  fs.writeFileSync(file, lines.length > 0 ? `${lines.join("\n")}\n` : "");
  return file;
}

function readGuard() {
  const cases = [];
  if (!fs.existsSync(GUARD_PATH)) return cases;
  for (const line of fs.readFileSync(GUARD_PATH, "utf8").split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed && !trimmed.startsWith("#")) cases.push(trimmed);
  }
  return [...new Set(cases)];
}

function writeGuard(passes) {
  const existing = fs.existsSync(GUARD_PATH) ? fs.readFileSync(GUARD_PATH, "utf8") : "";
  const comments = existing
    .split(/\r?\n/)
    .filter((line) => line.startsWith("#") || line.trim() === "")
    .join("\n")
    .replace(/\n+$/, "");
  const body = [...passes].sort().join("\n");
  fs.writeFileSync(GUARD_PATH, `${comments}\n${body ? `\n${body}\n` : ""}`);
}

function readBaseline(file) {
  const absolute = path.resolve(ROOT, file);
  if (!fs.existsSync(absolute)) fail(`baseline not found: ${absolute}`);
  const baseline = new Map();
  for (const [number, line] of fs.readFileSync(absolute, "utf8").split(/\r?\n/).entries()) {
    if (!line.trim()) continue;
    let record;
    try {
      record = JSON.parse(line);
    } catch (error) {
      fail(`baseline ${absolute}:${number + 1} is not JSON: ${error.message}`);
    }
    if (record.case) baseline.set(record.case, record);
  }
  return baseline;
}

function compareBaseline(records, baseline) {
  const current = new Map(records.map((record) => [record.case, record]));
  const regressions = [];
  const newPasses = [];
  for (const [casePath, old] of baseline) {
    const now = current.get(casePath);
    if (!now) continue;
    if (old.status === "pass" && now.status !== "pass") regressions.push(now);
    if (old.status !== "pass" && now.status === "pass") newPasses.push(now);
  }
  return { regressions, newPasses };
}

function suggestClass(records, signature) {
  const classes = records.map((record) => record.ledger_class).filter(Boolean);
  if (classes.length === records.length && classes.length > 0) {
    return `ledger ${classes[0]}`;
  }
  if (records.some((record) => record.upstream_flaky)) return "upstream flaky";
  if (/ERR_ONDE_NO_INTERNALS|Cannot find module ['"]internal\//.test(signature || "")) {
    return "skip-internals candidate";
  }
  if (/Cannot find module ['"](?:vm|inspector|v8|node:v8)['"]/.test(signature || "")) {
    return "unsupported (non-goal module)";
  }
  if (/EADDRINUSE|EADDRNOTAVAIL|ETIMEDOUT|ECONNRESET|ENOTFOUND/.test(signature || "")) {
    return "flaky candidate (network/port)";
  }
  if (/^timeout after \d+s$/.test(signature || "")) return "flaky candidate (timeout)";
  if (/AssertionError|ERR_ASSERTION/.test(signature || "")) {
    return "triage (assertion mismatch)";
  }
  if (/spawnSync|execSync|execFileSync|child_process/.test(signature || "")) return "gap (D50)";
  if (/ERR_[A-Z_]+/.test(signature || "")) return "gap (missing surface)";
  if (/not implemented|unsupported|Unsupported|not supported/.test(signature || "")) {
    return "gap (missing surface)";
  }
  return "triage (gap / divergence / flaky)";
}

function markdownCell(value) {
  return String(value ?? "")
    .replace(/\|/g, "\\|")
    .replace(/\r?\n/g, " ");
}

function tableRow(values) {
  return `| ${values.map(markdownCell).join(" | ")} |`;
}

function writeSummary({
  reportDir,
  opts,
  lock,
  oracleVersion,
  ondeVersion,
  adaptations,
  records,
  lintErrors,
  gate,
  baseline,
}) {
  const counts = statusCounts(records);
  const suites = opts.suites;
  const runnable = records.length - skippedCount(counts);
  const passRate = runnable > 0 ? ((counts.pass / runnable) * 100).toFixed(1) : "0.0";
  const lines = [
    "# Upstream Node sweep",
    "",
    `- date: ${new Date().toISOString()}`,
    `- node: ${oracleVersion}`,
    `- onde: ${path.relative(ROOT, opts.onde)} (${ondeVersion || "version unavailable"})`,
    `- suites: ${suites.join(", ")}`,
    `- jobs: ${opts.jobs}`,
    `- oracle: ${opts.oracle ? "on" : "off"}`,
    `- advisory: ${opts.advisory ? "on" : "off"}`,
    `- limit: ${opts.limit ?? "none"}`,
    `- filter: ${opts.filter ?? "none"}`,
    `- adaptations: ${adaptations.length > 0 ? adaptations.join(", ") : "none"}`,
    `- results: ${path.relative(ROOT, path.join(reportDir, "results.jsonl"))}`,
    "",
    "## Totals",
    "",
    tableRow(["selected", "green", "skipped", "failed", "timeout", "harness"]),
    tableRow(["---", "---", "---", "---", "---", "---"]),
    tableRow([
      records.length,
      counts.pass,
      skippedCount(counts),
      counts.fail,
      counts.timeout,
      counts.harness,
    ]),
    "",
    `Pass rate: ${passRate}% of ${runnable} runnable cases.`,
    "",
    "| status | count |",
    "| --- | --- |",
    ...STATUSES.map((status) => tableRow([status, counts[status]])),
    "",
    "## By suite",
    "",
    "| suite | selected | green | skip-test | skip-ledger | skip-flag | skip-internals | fail | timeout | harness |",
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |",
  ];
  for (const suite of suites) {
    const suiteRecords = records.filter((record) => record.suite === suite);
    const suiteCounts = statusCounts(suiteRecords);
    lines.push(
      tableRow([
        suite,
        suiteRecords.length,
        suiteCounts.pass,
        suiteCounts["skip-test"],
        suiteCounts["skip-ledger"],
        suiteCounts["skip-flag"],
        suiteCounts["skip-internals"],
        suiteCounts.fail,
        suiteCounts.timeout,
        suiteCounts.harness,
      ]),
    );
  }
  lines.push("", "## Gate", "", "| rule | result |", "| --- | --- |");
  lines.push(
    tableRow(["lint", lintErrors.length === 0 ? "pass" : `${lintErrors.length} error(s)`]),
  );
  lines.push(
    tableRow(["guard", `${gate.guardChecked} checked, ${gate.guardViolations.length} failed`]),
  );
  lines.push(tableRow(["regression", `${gate.regressions.length} case(s)`]));
  lines.push(tableRow(["unexplained", `${gate.unexplained.length} case(s)`]));
  lines.push(
    tableRow(["min-pass", opts.minPass === null ? "not set" : `${counts.pass}/${opts.minPass}`]),
  );
  lines.push(tableRow(["harness", `${counts.harness} case(s)`]));
  lines.push(
    tableRow([
      "verdict",
      gate.fatal
        ? "fatal"
        : gate.wouldFail
          ? opts.advisory
            ? "violations (advisory)"
            : "violations (failing)"
          : "clean",
    ]),
  );
  lines.push("");
  if (opts.advisory) {
    lines.push(
      "Advisory mode: guard, regression, unexplained and min-pass findings are reported but do " +
        "not fail the run. Ledger-lint and harness errors are always fatal.",
    );
    lines.push("");
  }
  if (lintErrors.length > 0) {
    lines.push("## Ledger lint errors", "");
    for (const error of lintErrors) lines.push(`- ${error}`);
    lines.push("");
  }
  if (gate.guardViolations.length > 0) {
    lines.push("## Guard violations", "");
    for (const record of gate.guardViolations) {
      lines.push(`- ${record.case}: ${record.status}`);
    }
    lines.push("");
  }
  if (gate.unexplained.length > 0) {
    lines.push("## Unexplained failures", "");
    for (const record of gate.unexplained.slice(0, 50)) {
      lines.push(`- ${record.case}: ${record.signature || record.status}`);
    }
    if (gate.unexplained.length > 50) {
      lines.push(`- ... and ${gate.unexplained.length - 50} more`);
    }
    lines.push("");
  }
  if (baseline) {
    lines.push("## Baseline", "");
    lines.push(`- previous file: ${baseline.file}`);
    lines.push(`- regressions: ${baseline.regressions.length}`);
    lines.push(`- newly passing: ${baseline.newPasses.length}`);
    for (const record of baseline.regressions.slice(0, 20)) {
      lines.push(`  - regression: ${record.case}`);
    }
    lines.push("");
  }
  fs.writeFileSync(path.join(reportDir, "summary.md"), `${lines.join("\n")}\n`);
}

function clusterFailures(records) {
  const clusters = new Map();
  for (const record of records) {
    if (record.status !== "fail" && record.status !== "timeout") continue;
    const signature = record.signature || record.status;
    if (!clusters.has(signature)) clusters.set(signature, []);
    clusters.get(signature).push(record);
  }
  return [...clusters.entries()]
    .map(([signature, cases]) => ({
      signature,
      cases,
      suggested: suggestClass(cases, signature),
    }))
    .sort((a, b) => b.cases.length - a.cases.length);
}

function writeTriage(reportDir, records) {
  const failures = records.filter(
    (record) => record.status === "fail" || record.status === "timeout",
  );
  const clusters = clusterFailures(records);
  const lines = [
    "# Triage",
    "",
    `- failures: ${failures.length} (${records.filter((r) => r.status === "fail").length} fail, ` +
      `${records.filter((r) => r.status === "timeout").length} timeout)`,
    `- unexplained: ${failures.filter((record) => !record.ledger_class && !record.upstream_flaky).length}`,
    "",
    "Signatures are the first meaningful stderr line (else stdout), skipping runner framing",
    "and source excerpts, with paths, ports and numbers normalised. Clusters are ordered by size.",
    "",
    "## Failure clusters",
    "",
    "| count | signature | suggested | examples |",
    "| ---: | --- | --- | --- |",
  ];
  for (const cluster of clusters.slice(0, 25)) {
    const examples = cluster.cases
      .slice(0, 3)
      .map((record) => record.case)
      .join("<br>");
    lines.push(tableRow([cluster.cases.length, cluster.signature, cluster.suggested, examples]));
  }
  if (clusters.length > 25) lines.push(`| ${clusters.length - 25} more clusters | | | |`);
  if (clusters.length === 0) lines.push("| 0 | no failures | | |");
  lines.push("", "## Unexplained failures", "");
  const unexplained = failures.filter((record) => !record.ledger_class && !record.upstream_flaky);
  if (unexplained.length === 0) {
    lines.push("None.");
  } else {
    lines.push("These need a ledger entry (`gap`, `divergence` or `flaky`) or a fix.");
    lines.push("");
    for (const record of unexplained.slice(0, 100)) {
      lines.push(`- ${record.case}: ${record.signature || record.status}`);
    }
    if (unexplained.length > 100) lines.push(`- ... and ${unexplained.length - 100} more`);
  }
  lines.push("");
  fs.writeFileSync(path.join(reportDir, "triage.md"), `${lines.join("\n")}\n`);
}

function gateReport(records, opts, lintErrors) {
  const green = records.filter((record) => record.status === "pass").length;
  const guard = readGuard();
  const scopeSuites = new Set(opts.suites);
  const scopeFilter = opts.filter;
  const guardChecked = guard.filter((casePath) => {
    const suite = SUITE_ORDER.find((name) => casePath.startsWith(`${SUITES[name]}/`));
    if (!suite || !scopeSuites.has(suite)) return false;
    return matchesFilter(casePath, scopeFilter);
  });
  const byCase = new Map(records.map((record) => [record.case, record]));
  const guardViolations = guardChecked
    .map((casePath) => byCase.get(casePath) || { case: casePath, status: "not-run" })
    .filter((record) => record.status !== "pass");
  const unexplained = records.filter(
    (record) =>
      (record.status === "fail" || record.status === "timeout") &&
      !record.ledger_class &&
      !record.upstream_flaky,
  );
  const harness = records.filter((record) => record.status === "harness");
  const minPass = opts.minPass === null || green >= opts.minPass;

  const baseline = opts.baseline
    ? (() => {
        const previous = readBaseline(opts.baseline);
        const comparison = compareBaseline(records, previous);
        return { file: path.resolve(ROOT, opts.baseline), ...comparison };
      })()
    : null;

  const gate = {
    lint: lintErrors.length === 0,
    guardChecked: guardChecked.length,
    guardViolations,
    regressions: baseline ? baseline.regressions : [],
    unexplained,
    harness,
    minPass,
    newPasses: baseline ? baseline.newPasses : [],
    fatal: lintErrors.length > 0 || harness.length > 0,
    wouldFail:
      lintErrors.length > 0 ||
      guardViolations.length > 0 ||
      (baseline ? baseline.regressions.length > 0 : false) ||
      unexplained.length > 0 ||
      !minPass ||
      harness.length > 0,
  };
  return { gate, baseline };
}

// ---------------------------------------------------------------------------
// Main

function ondeVersion(binary) {
  const result = spawnSync(binary, ["--version"], { encoding: "utf8" });
  if (result.error || result.status !== 0) return null;
  return (result.stdout || "").trim();
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  caseTimeoutMs = opts.timeout ?? DEFAULT_CASE_TIMEOUT_MS;
  if (opts.baseline) readBaseline(opts.baseline);
  const lock = readLock();
  const oracleVersion = ensureOracleVersion(lock);

  if (!fs.existsSync(opts.onde)) {
    fail(`onde binary not found: ${opts.onde} (run: cargo build -p ln-cli)`);
  }
  try {
    fs.accessSync(opts.onde, fs.constants.X_OK);
  } catch {
    fail(`onde binary is not executable: ${opts.onde}`);
  }

  if (!extractionIsCurrent(lock)) {
    const archive = await obtainArchive(lock);
    extractArchive(lock, archive);
  } else {
    log("fetch: extracted tree matches the lock");
  }
  const adaptations = adaptCommon();
  installShims();

  const casesBySuite = listCases();
  const ledgers = loadLedgers();
  const lintErrors = lintLedgers(ledgers, casesBySuite);
  if (lintErrors.length > 0) {
    for (const error of lintErrors) console.error(`lint: ${error}`);
    fail(`ledger lint failed with ${lintErrors.length} error(s)`);
  }

  const records = buildSelection(opts, ledgers, casesBySuite);
  if (records.length === 0) fail("no cases selected");
  if (opts.dryRun) {
    const counts = statusCounts(records);
    const pending = records.filter((record) => record.status === "pending").length;
    log(
      `dry-run: ${records.length} selected, ${pending} runnable, ` +
        `${skippedCount(counts)} skipped, ${counts.harness} harness`,
    );
    return;
  }

  await executeSelection(records, opts);

  const reportDir = opts.reportDir;
  fs.mkdirSync(reportDir, { recursive: true });
  const resultsFile = writeResults(reportDir, records);

  if (opts.update) {
    const passes = records
      .filter((record) => record.status === "pass")
      .map((record) => record.case);
    writeGuard(passes);
    log(`update: guard.txt now lists ${passes.length} case(s)`);
  }

  const { gate, baseline } = gateReport(records, opts, lintErrors);
  const counts = statusCounts(records);

  writeSummary({
    reportDir,
    opts,
    lock,
    oracleVersion,
    ondeVersion: ondeVersion(opts.onde),
    adaptations,
    records,
    lintErrors,
    gate,
    baseline,
  });
  writeTriage(reportDir, records);

  log("");
  log(
    `summary: ${records.length} selected, ${counts.pass} pass, ${counts.fail} fail, ` +
      `${counts.timeout} timeout, ${skippedCount(counts)} skipped, ${counts.harness} harness`,
  );
  log(`results: ${path.relative(ROOT, resultsFile)}`);
  log(`summary: ${path.relative(ROOT, path.join(reportDir, "summary.md"))}`);
  log(`triage:  ${path.relative(ROOT, path.join(reportDir, "triage.md"))}`);

  if (gate.fatal) {
    log("gate: fatal (lint or harness error)");
    process.exitCode = 1;
  } else if (gate.wouldFail) {
    if (opts.advisory) {
      log("gate: violations reported (advisory, exiting 0)");
    } else {
      log("gate: failed");
      process.exitCode = 1;
    }
  } else {
    log("gate: clean");
  }
}

main().catch((error) => {
  if (error instanceof HarnessError) {
    console.error(`harness error: ${error.message}`);
  } else {
    console.error(error && error.stack ? error.stack : String(error));
  }
  process.exitCode = 1;
});
