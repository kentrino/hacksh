import { assertRootCommandTree, commandAliases, commandEnvPath } from "@hacksh/parser";
import type {
  UsageArgumentSummary,
  UsageBuiltinFlagSummary,
  UsageOptionSummary,
} from "@hacksh/plain-printer";
import { commandBuiltins, describeCommand, type HelpCommand } from "./describe.ts";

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
  aliases?: readonly string[];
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

function describeLevel(
  command: HelpCommand,
  commandPath: readonly string[],
  root: HelpCommand,
  inheritedUnknownArgs = false,
): CommandTreeNode {
  const allowUnknownArgs = command.allowUnknownArgs ?? inheritedUnknownArgs;
  const commands = Object.entries(command.subCommands ?? {}).map(([key, child]) =>
    describeLevel(child, [...commandPath, key], root, allowUnknownArgs),
  );
  const name = commandPath.length > 0 ? commandPath.at(-1) : command.name;
  const aliases = commandPath.length > 0 ? commandAliases(command) : [];
  return {
    ...describeCommand(command, commandEnvPath(root.name, commandPath), name),
    ...(aliases.length > 0 ? { aliases } : {}),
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
export function describeCommandTree(root: HelpCommand): CommandTreeNode {
  assertRootCommandTree(root);
  return describeLevel(root, [], root);
}
