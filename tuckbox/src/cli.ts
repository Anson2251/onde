/**
 * `tuckbox` entry point: argument parsing, dispatch, exit codes.
 *
 * Exit codes (docs/plans/tuckbox-plan.md §2): 0 ok, 1 a failure the user can act on, 2 usage.
 */

import { add, ci, install, ls, remove, type CommandContext } from "./commands";
import {
  pluginAdd,
  pluginCi,
  pluginInstall,
  pluginLs,
  pluginPack,
  pluginRemove,
  pluginVerify,
  validateTargetOverride,
  type PluginCommandContext,
} from "./plugin-commands";
import type { SdkTarget } from "./types";

const USAGE = `tuckbox — install npm packages and onde plugins

Usage:
  tuckbox install            resolve package.json and install
  tuckbox ci                 install exactly what the lockfile says
  tuckbox add <name>[@range] add a dependency and install
  tuckbox remove <name>      remove a dependency and install
  tuckbox ls                 print the resolved tree
  tuckbox plugin <cmd> ...   manage local .tar.zst onde plugins (see 'tuckbox plugin --help')

Options:
  --registry <url>   registry to use (default https://registry.npmjs.org)
  --prod             skip devDependencies
  --verbose          report each step
  -h, --help         show this text
`;

const PLUGIN_USAGE = `tuckbox plugin — pack, install, verify, and remove .tar.zst onde plugins

Usage:
  tuckbox plugin pack [dir] [-o <out.tar.zst>] [--level <1-22>]
  tuckbox plugin add <archive.tar.zst>... [--target <triple>] [--ignore-engines]
  tuckbox plugin install [--target <triple>] [--ignore-engines]
  tuckbox plugin ci [--target <triple>] [--ignore-engines]
  tuckbox plugin verify
  tuckbox plugin remove <id>...
  tuckbox plugin ls
`;

export type PluginSubcommand = "pack" | "add" | "install" | "ci" | "verify" | "remove" | "ls" | "help";

export interface ParsedArgs {
  command: "install" | "ci" | "add" | "remove" | "ls" | "plugin" | "help";
  pluginSubcommand?: PluginSubcommand;
  positional: string[];
  registry: string;
  prod: boolean;
  verbose: boolean;
  outPath?: string;
  level?: number;
  target?: SdkTarget;
  ignoreEngines?: boolean;
}

const DEFAULT_REGISTRY = "https://registry.npmjs.org";

/** Parse `tuckbox plugin <subcommand> ...` arguments. */
function parsePluginArgs(argv: string[], verbose: boolean): ParsedArgs {
  const parsed: ParsedArgs = {
    command: "plugin",
    pluginSubcommand: "help",
    positional: [],
    registry: DEFAULT_REGISTRY,
    prod: false,
    verbose,
  };

  let index = 0;
  let sawSub = false;

  while (index < argv.length) {
    const arg = argv[index] as string;
    index += 1;

    if (arg === "-h" || arg === "--help") {
      parsed.pluginSubcommand = "help";
      return parsed;
    }
    if (arg === "--verbose") {
      parsed.verbose = true;
      continue;
    }
    if (arg === "--ignore-engines") {
      parsed.ignoreEngines = true;
      continue;
    }
    if (arg === "-o" || arg === "--out") {
      const value = argv[index];
      if (value === undefined) throw new Error(`${arg} needs a file path`);
      parsed.outPath = value;
      index += 1;
      continue;
    }
    if (arg === "--level") {
      const value = argv[index];
      if (value === undefined) throw new Error("--level needs an integer 1..22");
      const n = Number(value);
      if (!Number.isInteger(n) || n < 1 || n > 22) {
        throw new Error(`--level must be an integer between 1 and 22 (got ${value})`);
      }
      parsed.level = n;
      index += 1;
      continue;
    }
    if (arg === "--target") {
      const value = argv[index];
      if (value === undefined) throw new Error("--target needs a Rust target triple");
      parsed.target = validateTargetOverride(value);
      index += 1;
      continue;
    }
    if (arg.startsWith("-")) throw new Error(`unknown option: ${arg}`);

    if (!sawSub) {
      if (
        arg !== "pack" &&
        arg !== "add" &&
        arg !== "install" &&
        arg !== "ci" &&
        arg !== "verify" &&
        arg !== "remove" &&
        arg !== "ls"
      ) {
        throw new Error(`unknown plugin subcommand: ${arg}`);
      }
      parsed.pluginSubcommand = arg;
      sawSub = true;
      continue;
    }

    parsed.positional.push(arg);
  }

  if (!sawSub) {
    parsed.pluginSubcommand = "help";
    return parsed;
  }

  const sub = parsed.pluginSubcommand;
  if (sub === "add" && parsed.positional.length === 0) {
    throw new Error("tuckbox plugin add needs at least one .tar.zst archive path");
  }
  if (sub === "remove" && parsed.positional.length === 0) {
    throw new Error("tuckbox plugin remove needs at least one plugin id");
  }
  if (sub === "pack" && parsed.positional.length > 1) {
    throw new Error("tuckbox plugin pack takes at most one directory path");
  }
  if ((sub === "install" || sub === "ci" || sub === "verify" || sub === "ls") && parsed.positional.length > 0) {
    throw new Error(`tuckbox plugin ${sub} takes no positional arguments`);
  }

  return parsed;
}

/** Parse argv (already without `node` and the script path). Throws a usage error message. */
export function parseArgs(argv: string[]): ParsedArgs {
  const parsed: ParsedArgs = {
    command: "install",
    positional: [],
    registry: DEFAULT_REGISTRY,
    prod: false,
    verbose: false,
  };

  let index = 0;
  let sawCommand = false;

  while (index < argv.length) {
    const arg = argv[index] as string;
    index += 1;

    if (arg === "-h" || arg === "--help") {
      parsed.command = "help";
      return parsed;
    }
    if (arg === "--registry") {
      const value = argv[index];
      if (value === undefined) throw new Error("--registry needs a value");
      parsed.registry = value;
      index += 1;
      continue;
    }
    if (arg === "--prod") {
      parsed.prod = true;
      continue;
    }
    if (arg === "--verbose") {
      parsed.verbose = true;
      continue;
    }
    if (arg.startsWith("-")) throw new Error(`unknown option: ${arg}`);

    if (!sawCommand) {
      if (arg === "plugin") {
        return parsePluginArgs(argv.slice(index), parsed.verbose);
      }
      if (arg !== "install" && arg !== "ci" && arg !== "add" && arg !== "remove" && arg !== "ls") {
        throw new Error(`unknown command: ${arg}`);
      }
      parsed.command = arg;
      sawCommand = true;
      continue;
    }

    parsed.positional.push(arg);
  }

  if (parsed.command === "help") return parsed;
  if ((parsed.command === "add" || parsed.command === "remove") && parsed.positional.length === 0) {
    throw new Error(`tuckbox ${parsed.command} needs at least one package name`);
  }
  if ((parsed.command === "install" || parsed.command === "ci" || parsed.command === "ls") &&
      parsed.positional.length > 0) {
    throw new Error(`tuckbox ${parsed.command} takes no arguments`);
  }

  return parsed;
}

/** Run one invocation and return the exit code. */
export async function run(argv: string[]): Promise<number> {
  let parsed: ParsedArgs;
  try {
    parsed = parseArgs(argv);
  } catch (error) {
    process.stderr.write(`tuckbox: ${(error as Error).message}\n\n${USAGE}`);
    return 2;
  }

  if (parsed.command === "help") {
    process.stdout.write(USAGE);
    return 0;
  }

  if (parsed.command === "plugin" && parsed.pluginSubcommand === "help") {
    process.stdout.write(PLUGIN_USAGE);
    return 0;
  }

  const context: CommandContext = {
    dir: process.cwd(),
    registry: parsed.registry,
    prod: parsed.prod,
    verbose: parsed.verbose,
    out: (line) => process.stdout.write(`${line}\n`),
    err: (line) => process.stderr.write(`${line}\n`),
  };

  try {
    switch (parsed.command) {
      case "install":
        return await install(context);
      case "ci":
        return await ci(context);
      case "add":
        return await add(context, parsed.positional);
      case "remove":
        return await remove(context, parsed.positional);
      case "ls":
        return await ls(context);
      case "plugin": {
        const pluginCtx: PluginCommandContext = {
          dir: context.dir,
          verbose: context.verbose,
          out: context.out,
          err: context.err,
          hostTarget: parsed.target,
          ignoreEngines: parsed.ignoreEngines,
        };
        switch (parsed.pluginSubcommand) {
          case "pack":
            return pluginPack(pluginCtx, parsed.positional[0] ?? ".", {
              outPath: parsed.outPath,
              level: parsed.level,
            });
          case "add":
            return pluginAdd(pluginCtx, parsed.positional);
          case "install":
            return pluginInstall(pluginCtx);
          case "ci":
            return pluginCi(pluginCtx);
          case "verify":
            return pluginVerify(pluginCtx);
          case "remove":
            return pluginRemove(pluginCtx, parsed.positional);
          case "ls":
            return pluginLs(pluginCtx);
          default:
            process.stdout.write(PLUGIN_USAGE);
            return 0;
        }
      }
    }
  } catch (error) {
    context.err(`tuckbox: ${describe(error)}`);
    if (parsed.verbose && (error as Error).stack !== undefined) {
      context.err((error as Error).stack as string);
    }
    return 1;
  }
}

/** One line for the user: `CODE: message` when the error carries a Node-style code. */
function describe(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  const code = (error as Error & { code?: unknown }).code;
  return typeof code === "string" ? `${code}: ${error.message}` : error.message;
}
