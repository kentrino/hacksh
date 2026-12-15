import {
  commandEnvPath,
  describeCommand,
  commandBuiltins,
  displayVersion,
  envEncoding,
} from "@hacksh/parser";
import { BOOLEAN_SPELLINGS, type ArgsSchema, type InputValueType } from "@hacksh/schema";
import {
  assertRootCommandTree,
  resolveCommandPath,
  type AnyCommandDef,
  type RootCommandDef,
} from "./command.ts";
import {
  formatUsage as formatHelp,
  type Printer,
  type PrintStream,
  type UsageArgumentSummary,
  type UsageBuiltinFlagSummary,
  type UsageCommandSummary,
  type UsageOptionSummary,
  type UsageSummary,
} from "@hacksh/printer";
import { createPrettyPrinter } from "./printer-api.ts";

export type {
  InputValueType,
  UsageArgumentSummary,
  UsageBuiltinFlagSummary,
  UsageCommandSummary,
  UsageOptionSummary,
  UsageSummary,
};

/**
 * One command and its descendants.
 *
 * `commandPath` is empty at the command passed to `describeCommandTree`.
 * Each child appends its subcommand key, which is also its `name`.
 * Hidden commands stay in `commands` with `hidden: true`.
 * Arguments after `--` are passthrough for every command and are not a field here.
 * `opaque` is true when the args object itself has a check, refinement, or transform.
 * Field-level checks are `opaque` on `arguments` and `options` instead.
 * `options` are this command's own options. The root node's `options` are the root options.
 * `describeCommandTree` does not reject duplicate environment names. `runCommand` checks the path it actually routes.
 */
export interface CommandTreeNode {
  name: string;
  commandPath: readonly string[];
  version?: string;
  description?: string;
  hidden: boolean;
  runnable: boolean;
  allowUnknownArgs: boolean;
  opaque: boolean;
  arguments: readonly UsageArgumentSummary[];
  options: readonly UsageOptionSummary[];
  /** Built-in flags the parser accepts for this command. `--version` appears only on a root with `version`. */
  builtins: readonly UsageBuiltinFlagSummary[];
  commands: readonly CommandTreeNode[];
}

function heading(command: AnyCommandDef, name: string | undefined): string | undefined {
  const version = displayVersion(command);
  const identity = name
    ? `${name}${version ? ` v${version}` : ""}`
    : version
      ? `v${version}`
      : undefined;
  if (command.description && identity) return `${command.description} (${identity})`;
  return command.description ?? identity;
}

function describeLevel(
  command: AnyCommandDef,
  commandPath: readonly string[],
  root: AnyCommandDef,
  inheritedUnknownArgs = false,
): CommandTreeNode {
  const allowUnknownArgs = command.allowUnknownArgs ?? inheritedUnknownArgs;
  const commands = Object.entries(command.subCommands ?? {}).map(([key, child]) =>
    describeLevel(child, [...commandPath, key], root, allowUnknownArgs),
  );
  const name = commandPath.length > 0 ? commandPath.at(-1) : command.name;
  return {
    ...describeCommand(command, commandEnvPath(root.name, commandPath), name),
    builtins: commandBuiltins(root, command, commandPath),
    allowUnknownArgs,
    commandPath,
    commands,
  };
}

/**
 * Describe `root` and every nested subcommand.
 * The passed command is the root. `commandPath` is `[]`, and environment names are derived from that command.
 * It validates the root tree like `runCommand` and throws `TypeError` for a broken one.
 * This does not call `run`, does not mutate `root`, and does not reject duplicate environment names.
 */
export function describeCommandTree(
  root: RootCommandDef<ArgsSchema, Record<string, any>, any, any>,
): CommandTreeNode {
  assertRootCommandTree(root);
  return describeLevel(root, [], root);
}

export interface UsageOptions {
  /** Subcommand keys relative to the supplied command. An empty path selects that command. */
  readonly commandPath?: readonly string[];
}

/**
 * Build a serializable help summary without retaining command or schema objects.
 * It does not validate the command tree.
 */
export function summarizeUsage(root: AnyCommandDef, options?: UsageOptions): UsageSummary {
  const commandPath = options?.commandPath ?? [];
  const { command, unknownToken } = resolveCommandPath(root, commandPath);
  if (unknownToken === "") throw new TypeError("Command path contains an empty segment");
  if (unknownToken !== undefined) throw new TypeError(`Unknown command \`${unknownToken}\``);
  const name = commandPath.length > 0 ? commandPath.at(-1) : command.name;
  const described = describeCommand(command, commandEnvPath(root.name, commandPath), name);
  const argSyntax = described.arguments.map((argument) =>
    argument.variadic
      ? `[${argument.name}...]`
      : argument.required
        ? `<${argument.name}>`
        : `[${argument.name}]`,
  );
  const hasSubCommands = Boolean(
    command.subCommands && Object.keys(command.subCommands).length > 0,
  );
  const commands = Object.entries(command.subCommands ?? {})
    .filter(([, child]) => !child.hidden)
    .map(([name, child]) => ({
      name,
      ...(child.description === undefined ? {} : { description: child.description }),
    }));
  const title = heading(command, name);
  const invocation = [root.name ?? "command", ...commandPath].join(" ");
  let synopsisTail = "";
  if (argSyntax.length > 0 && hasSubCommands) {
    synopsisTail = ` ${argSyntax.join(" ")} | <COMMAND>`;
  } else if (argSyntax.length > 0) {
    synopsisTail = ` ${argSyntax.join(" ")}`;
  } else if (hasSubCommands) {
    synopsisTail = ` ${command.run ? "[COMMAND]" : "<COMMAND>"}`;
  }
  return {
    name: described.name,
    ...(title === undefined ? {} : { heading: title }),
    ...(described.version === undefined ? {} : { version: described.version }),
    ...(described.description === undefined ? {} : { description: described.description }),
    synopsis: `${invocation} [OPTIONS]${synopsisTail}`,
    arguments: described.arguments,
    options: described.options,
    rootOptions:
      commandPath.length > 0 ? describeCommand(root, commandEnvPath(root.name, [])).options : [],
    commands,
    builtins: commandBuiltins(root, command, commandPath),
  };
}

function annotateEnv(option: UsageOptionSummary): UsageOptionSummary {
  if (option.env === undefined) return option;
  const form = option.repeatable ? "repeatable" : option.valueType === "json" ? "json" : "single";
  const encoding = envEncoding(form);
  if (encoding) return { ...option, env: `${option.env}=<${encoding.label}>` };
  if (option.takesValue) return option;
  return { ...option, env: `${option.env}=${BOOLEAN_SPELLINGS.join("|")}` };
}

function formatUsage(summary: UsageSummary): string {
  return formatHelp({
    ...summary,
    options: summary.options.map(annotateEnv),
    rootOptions: summary.rootOptions.map(annotateEnv),
  });
}
export interface ShowUsageOptions extends UsageOptions {
  /** Defaults to the built-in pretty printer on process stdout and stderr. */
  printer?: Printer;
  stream?: PrintStream;
}

/** Generate usage text without writing to stdout or stderr. It does not validate the command tree. */
export function renderUsage(command: AnyCommandDef, options?: UsageOptions): string {
  return formatUsage(summarizeUsage(command, options));
}

/**
 * Generate a usage event and await its printer.
 * Omit `printer` to print with `createPrettyPrinter()`.
 * It does not validate the command tree, so it accepts a partial tree.
 */
export async function showUsage(command: AnyCommandDef, options?: ShowUsageOptions): Promise<void> {
  const usage = summarizeUsage(command, options);
  const text = formatUsage(usage);
  const printer = options?.printer ?? createPrettyPrinter();
  return printer.print({
    type: "usage",
    usage,
    text,
    stream: options?.stream ?? "stdout",
  });
}
