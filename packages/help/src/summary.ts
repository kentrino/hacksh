import { commandAliases, commandEnvPath, resolveCommandPath } from "@hacksh/parser";
import type { UsageSummary } from "@hacksh/plain-printer";
import { commandBuiltins, describeCommand, displayVersion, type HelpCommand } from "./describe.ts";

function heading(command: HelpCommand, name: string | undefined): string | undefined {
  const version = displayVersion(command);
  const identity = name
    ? `${name}${version ? ` v${version}` : ""}`
    : version
      ? `v${version}`
      : undefined;
  if (command.description && identity) return `${command.description} (${identity})`;
  return command.description ?? identity;
}

export interface UsageOptions {
  /** Subcommand keys relative to the supplied command. An empty path selects that command. */
  readonly commandPath?: readonly string[];
}

/**
 * Build a serializable help summary without retaining command or schema objects.
 * It does not validate the command tree.
 */
export function summarizeUsage(root: HelpCommand, options?: UsageOptions): UsageSummary {
  const requestedPath = options?.commandPath ?? [];
  const { command, commandPath, unknownToken } = resolveCommandPath(root, requestedPath);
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
    .map(([name, child]) => {
      const aliases = commandAliases(child);
      return {
        name,
        ...(aliases.length > 0 ? { aliases } : {}),
        ...(child.description === undefined ? {} : { description: child.description }),
      };
    });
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
