import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { describeCommandTree, type CommandTreeNode } from "@hacksh/help";
import { BUILTIN_COMPLETION_COMMAND } from "@hacksh/parser";
import type { TerminalOutput, UsageOptionSummary } from "@hacksh/plain-printer";
import type { AnyCommandDef, CommandDef } from "./command.ts";

const COMPLETE_PROTOCOL_VERSION = "v1";

const ZSH_SETUP_SNIPPET = [
  'fpath+=("${XDG_DATA_HOME:-$HOME/.local/share}/hacksh/completions/zsh")',
  "autoload -Uz compinit && compinit",
].join("\n");

/** Check whether a command node is a built-in shell completion command. */
export function isBuiltinCompletionCommand(command: AnyCommandDef): boolean {
  return command[BUILTIN_COMPLETION_COMMAND] === true;
}

/** Generate a thin zsh completion function that delegates to `<cli> __complete v1 -- ...`. */
export function renderZshCompletionScript(cliName: string): string {
  const fnName = `_${cliName}`;
  return [
    `#compdef ${cliName}`,
    "",
    `${fnName}() {`,
    "  local out",
    "  local -a candidates",
    '  out="$("${words[1]}" __complete v1 -- "${(@)words[2,CURRENT-1]}" "$PREFIX" 2>/dev/null)" || return 1',
    '  [[ -z "$out" ]] && return 0',
    '  candidates=("${(@0)out}")',
    "  compadd -a candidates",
    "}",
    "",
    `${fnName} "$@"`,
    "",
  ].join("\n");
}

/** Resolve `${XDG_DATA_HOME:-~/.local/share}/hacksh/completions/zsh/_<cli>` from the app's data path. */
export function resolveZshCompletionPath(appDataDir: string, cliName: string): string {
  return path.join(path.dirname(appDataDir), "hacksh", "completions", "zsh", `_${cliName}`);
}

function createCompletionSubcommand(cliName?: string): AnyCommandDef {
  const resolveCliName = (fallbackDataDir: string): string =>
    cliName ?? path.basename(fallbackDataDir);

  const installCommand: CommandDef = {
    description: "Install zsh completion script",
    [BUILTIN_COMPLETION_COMMAND]: true,
    async run(ctx) {
      const name = resolveCliName(ctx.paths.data);
      const filePath = resolveZshCompletionPath(ctx.paths.data, name);
      await mkdir(path.dirname(filePath), { recursive: true });
      await writeFile(filePath, renderZshCompletionScript(name), "utf8");
      ctx.output.println(`Installed zsh completion to ${filePath}`);
      ctx.output.println("");
      ctx.output.println(
        "Add this once to your ~/.zshrc (before compinit if you already call it):",
      );
      ctx.output.println(ZSH_SETUP_SNIPPET);
      return 0;
    },
  };

  const zshCommand: CommandDef = {
    description: "Print zsh completion script",
    [BUILTIN_COMPLETION_COMMAND]: true,
    run(ctx) {
      const name = resolveCliName(ctx.paths.data);
      ctx.output.print(renderZshCompletionScript(name));
      return 0;
    },
  };

  return {
    description: "Manage shell completions",
    [BUILTIN_COMPLETION_COMMAND]: true,
    subCommands: {
      install: installCommand,
      zsh: zshCommand,
    },
  };
}

/**
 * Return `root` with the built-in `completion` subcommand attached when `root.completion === true`.
 * Does not mutate `root` or `root.subCommands`.
 */
export function withCompletionSupport<T extends AnyCommandDef>(root: T): T {
  if (root.completion !== true) return root;
  const existing = root.subCommands?.completion;
  if (existing !== undefined) return root;
  return {
    ...root,
    subCommands: {
      ...root.subCommands,
      completion: createCompletionSubcommand(root.name),
    },
  };
}

function activeOptions(
  rootNode: CommandTreeNode,
  node: CommandTreeNode,
): readonly UsageOptionSummary[] {
  return node === rootNode ? rootNode.options : [...node.options, ...rootNode.options];
}

function findExactFlag(
  options: readonly UsageOptionSummary[],
  token: string,
): UsageOptionSummary | undefined {
  return options.find((option) => option.flags.includes(token));
}

function isKnownFlagToken(
  rootNode: CommandTreeNode,
  node: CommandTreeNode,
  token: string,
): boolean {
  if (!token.startsWith("-") || token === "-") return false;
  const options = activeOptions(rootNode, node);
  if (token.startsWith("--")) {
    const eqIndex = token.indexOf("=");
    const flagPart = eqIndex === -1 ? token : token.slice(0, eqIndex);
    if (findExactFlag(options, flagPart) !== undefined) return true;
    if (
      eqIndex === -1 &&
      options.some((option) => option.negatable && `--no-${option.name}` === flagPart)
    ) {
      return true;
    }
    return node.builtins.some((builtin) => builtin.flags.includes(flagPart));
  }
  if (token.length === 2) {
    if (findExactFlag(options, token) !== undefined) return true;
    return node.builtins.some((builtin) => builtin.flags.includes(token));
  }
  return false;
}

function uniqueMatching(items: readonly string[], prefix: string): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const item of items) {
    if (!item.startsWith(prefix) || seen.has(item)) continue;
    seen.add(item);
    result.push(item);
  }
  return result;
}

/**
 * Compute completion candidates from a `CommandTreeNode` and argv words (`[...committed, current]`).
 * Never runs command handlers or side-effecting setup.
 */
export function completeCommandTree(tree: CommandTreeNode, words: readonly string[]): string[] {
  const committed = words.length > 0 ? words.slice(0, -1) : [];
  const current = words.length > 0 ? words[words.length - 1]! : "";

  const rootNode = tree;
  let node = tree;
  let expectingValueFor: UsageOptionSummary | undefined;
  let positionalCount = 0;

  for (const token of committed) {
    if (token === "--") {
      return [];
    }

    if (expectingValueFor !== undefined) {
      if (isKnownFlagToken(rootNode, node, token)) {
        expectingValueFor = undefined;
      } else {
        expectingValueFor = undefined;
        continue;
      }
    }

    if (token.startsWith("--")) {
      if (token.includes("=")) continue;
      const opt = findExactFlag(activeOptions(rootNode, node), token);
      if (opt?.takesValue) expectingValueFor = opt;
      continue;
    }

    if (token.startsWith("-") && token.length >= 2) {
      const options = activeOptions(rootNode, node);
      for (let i = 1; i < token.length; i += 1) {
        const opt = findExactFlag(options, `-${token[i]}`);
        if (!opt) break;
        if (opt.takesValue) {
          if (i === token.length - 1) expectingValueFor = opt;
          break;
        }
      }
      continue;
    }

    const match = node.commands.find(
      (child) => child.name === token || child.aliases?.includes(token),
    );
    if (match !== undefined) {
      if (match.hidden) return [];
      node = match;
      positionalCount = 0;
      continue;
    }

    if (node.arguments.length > 0) {
      positionalCount += 1;
      continue;
    }

    if (node.commands.length > 0) {
      return [];
    }

    positionalCount += 1;
  }

  if (expectingValueFor !== undefined) {
    return expectingValueFor.choices ? uniqueMatching(expectingValueFor.choices, current) : [];
  }

  if (current.startsWith("--") && current.includes("=")) {
    const eqIndex = current.indexOf("=");
    const flagPart = current.slice(0, eqIndex);
    const valuePrefix = current.slice(eqIndex + 1);
    const opt = findExactFlag(activeOptions(rootNode, node), flagPart);
    if (!opt || !opt.takesValue || !opt.choices) return [];
    return uniqueMatching(opt.choices, valuePrefix).map((choice) => `${flagPart}=${choice}`);
  }

  if (current.startsWith("-")) {
    const flags: string[] = [];
    for (const opt of activeOptions(rootNode, node)) {
      flags.push(...opt.flags);
      if (opt.negatable && current.startsWith("--no")) {
        flags.push(`--no-${opt.name}`);
      }
    }
    for (const builtin of node.builtins) {
      flags.push(...builtin.flags);
    }
    return uniqueMatching(flags, current);
  }

  const items: string[] = [];
  for (const child of node.commands) {
    if (!child.hidden) items.push(child.name);
  }
  const positionalArg =
    positionalCount < node.arguments.length
      ? node.arguments[positionalCount]
      : node.arguments.at(-1)?.variadic
        ? node.arguments.at(-1)
        : undefined;
  if (positionalArg?.choices) {
    items.push(...positionalArg.choices);
  }
  return uniqueMatching(items, current);
}

/** Compute completion candidates for a root command using `describeCommandTree`. */
export function completeCommand(root: AnyCommandDef, words: readonly string[]): string[] {
  const tree = describeCommandTree(withCompletionSupport(root));
  return completeCommandTree(tree, words);
}

/**
 * Handle `__complete v1 -- <words...>` directly without running command handlers, config, or logging.
 * Unknown protocol versions or malformed invocations write nothing to stdout and return exit code 1.
 */
export function handleCompleteInvocation(
  root: AnyCommandDef,
  argv: readonly string[],
  options: { readonly stdout?: TerminalOutput },
): number {
  const protocolVersion = argv[1];
  const separator = argv[2];
  if (protocolVersion !== COMPLETE_PROTOCOL_VERSION || separator !== "--") {
    return 1;
  }
  const candidates = completeCommand(root, argv.slice(3));
  if (candidates.length > 0) {
    const stdout = options.stdout ?? process.stdout;
    stdout.write(candidates.join("\0"));
  }
  return 0;
}
