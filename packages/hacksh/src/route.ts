import {
  assertUniqueEnvNames,
  commandEnvPath,
  ownedArgv,
  tokenizeCommandArgs,
  type TokenizedCommandArgs,
} from "@hacksh/parser";
import { readPositionals, schemaShape } from "@hacksh/schema";
import {
  assertRootCommandTree,
  assertValidCommandName,
  findSubcommand,
  type AnyCommandDef,
} from "./command.ts";
import { HackshError, setUsageCommand } from "./errors.ts";

interface RoutedCommand {
  command: AnyCommandDef;
  name: string | undefined;
  allowUnknownArgs: boolean;
}

export interface CommandSegment extends RoutedCommand {
  rawArgs: string[];
  tokenized: TokenizedCommandArgs;
}

export interface CommandRoute extends CommandSegment {
  commandPath: readonly string[];
  parents: CommandSegment[];
  segments: CommandSegment[];
  /** Argv not consumed as a completed command segment. Includes `unknownToken` when set. */
  rest: readonly string[];
  unknownToken?: string;
  /** Subcommand keys of `command`, including hidden commands. */
  candidates: readonly string[];
}

interface RouteWalk {
  readonly parents: CommandSegment[];
  readonly segments: CommandSegment[];
  readonly commandPath: string[];
}

interface RouteTerminal extends RoutedCommand {
  readonly commandPath: readonly string[];
  readonly candidates: readonly string[];
  readonly segment?: CommandSegment;
  readonly unknownToken?: string;
  readonly rest?: readonly string[];
  readonly rawArgs?: string[];
  readonly tokenized?: TokenizedCommandArgs;
}

function tokensBefore(tokenized: TokenizedCommandArgs, endIndex: number): TokenizedCommandArgs {
  return { ...tokenized, tokens: tokenized.tokens.filter((token) => token.index < endIndex) };
}

function liftedArgv(
  rawArgs: readonly string[],
  tokenized: TokenizedCommandArgs,
  ancestors: number,
): string[][] {
  return Array.from({ length: ancestors }, (_, owner) => ownedArgv(rawArgs, tokenized, owner));
}

function parsedTokens(
  command: AnyCommandDef,
  owned: readonly string[],
  acceptVersion: boolean,
): TokenizedCommandArgs {
  return tokenizeCommandArgs(command, owned, [], acceptVersion);
}

function walkCommand(
  current: RoutedCommand,
  rawArgs: readonly string[],
  ancestors: readonly AnyCommandDef[],
  state: RouteWalk,
): { terminal: RouteTerminal; lifted: string[][] } {
  const { command } = current;
  const tokenized = tokenizeCommandArgs(command, rawArgs, ancestors);
  // Only the root segment accepts --version, and only when the root declares a version.
  const acceptVersion = ancestors.length === 0 && command.version !== undefined;
  const positional = command.subCommands
    ? tokenized.tokens.find((token) => token.kind === "positional")
    : undefined;
  const candidates = Object.keys(command.subCommands ?? {});
  const makeTerminal = () => {
    const parsed = parsedTokens(command, ownedArgv(rawArgs, tokenized, undefined), acceptVersion);
    const segment = {
      ...current,
      rawArgs: [...rawArgs],
      tokenized: { ...parsed, passthrough: tokenized.passthrough },
    };
    state.segments.push(segment);
    return {
      terminal: { ...current, commandPath: [...state.commandPath], candidates, segment },
      lifted: liftedArgv(rawArgs, tokenized, ancestors.length),
    };
  };
  if (positional === undefined) {
    return makeTerminal();
  }

  const key = rawArgs[positional.index]!;
  const prefix = tokensBefore(tokenized, positional.index);
  const child = findSubcommand(command, key);
  if (child === undefined) {
    if (command.args && readPositionals(schemaShape(command.args))) {
      return makeTerminal();
    }
    const rawPrefix = rawArgs.slice(0, positional.index);
    return {
      terminal: {
        ...current,
        commandPath: [...state.commandPath],
        candidates,
        unknownToken: key,
        rest: rawArgs.slice(positional.index),
        rawArgs: [...rawPrefix],
        tokenized: tokenizeCommandArgs(command, rawPrefix),
      },
      lifted: liftedArgv(rawArgs, prefix, ancestors.length),
    };
  }

  assertValidCommandName(key, "Subcommand name");
  if (child.name !== undefined) assertValidCommandName(child.name, "Command name");
  const prefixOwned = ownedArgv(rawArgs, prefix, undefined);
  const segment: CommandSegment = {
    ...current,
    rawArgs: [...prefixOwned],
    tokenized: parsedTokens(command, prefixOwned, acceptVersion),
  };
  state.parents.push(segment);
  state.segments.push(segment);
  state.commandPath.push(key);
  const descended = {
    command: child,
    name: key,
    allowUnknownArgs: child.allowUnknownArgs ?? current.allowUnknownArgs,
  };
  // Only the root command's options stay visible below it.
  const inherited = ancestors.length === 0 ? [command] : ancestors;
  const childResult = walkCommand(descended, rawArgs.slice(positional.index + 1), inherited, state);
  const owned = [...segment.rawArgs, ...(childResult.lifted[ancestors.length] ?? [])];
  segment.rawArgs = owned;
  segment.tokenized = parsedTokens(command, owned, acceptVersion);
  state.commandPath.pop();
  const prefixLifted = liftedArgv(rawArgs, prefix, ancestors.length);
  return {
    terminal: childResult.terminal,
    lifted: prefixLifted.map((pieces, index) => [...pieces, ...(childResult.lifted[index] ?? [])]),
  };
}

/**
 * Resolve argv to a command without running it and without throwing on an unknown subcommand.
 * Does not check environment-name uniqueness. `resolveCommand` does that after a successful route.
 */
export function resolveCommandRoute(root: AnyCommandDef, rawArgs: readonly string[]): CommandRoute {
  const parents: CommandSegment[] = [];
  const segments: CommandSegment[] = [];
  const { terminal } = walkCommand(
    { command: root, name: root.name, allowUnknownArgs: root.allowUnknownArgs ?? false },
    rawArgs,
    [],
    { parents, segments, commandPath: [] },
  );
  if (terminal.unknownToken !== undefined) {
    return {
      command: terminal.command,
      name: terminal.name,
      allowUnknownArgs: terminal.allowUnknownArgs,
      commandPath: terminal.commandPath,
      parents,
      segments,
      rawArgs: terminal.rawArgs ?? [],
      tokenized: terminal.tokenized ?? tokenizeCommandArgs(terminal.command, []),
      rest: terminal.rest ?? [],
      unknownToken: terminal.unknownToken,
      candidates: terminal.candidates,
    };
  }
  return {
    ...terminal.segment!,
    commandPath: terminal.commandPath,
    parents,
    segments,
    rest: [],
    candidates: terminal.candidates,
  };
}

export function visibleCommandKeys(command: AnyCommandDef): readonly string[] {
  return Object.entries(command.subCommands ?? {})
    .filter(([, child]) => child.hidden !== true)
    .map(([key]) => key);
}

export function resolveCommand(root: AnyCommandDef, rawArgs: readonly string[]): CommandRoute {
  assertRootCommandTree(root);
  const route = resolveCommandRoute(root, rawArgs);
  if (route.unknownToken !== undefined) {
    throw setUsageCommand(
      new HackshError(`Unknown command \`${route.unknownToken}\``, {
        kind: "usage",
        reason: "unknown-command",
        route: {
          commandPath: route.commandPath,
          token: route.unknownToken,
          candidates: visibleCommandKeys(route.command),
        },
      }),
      route.command,
    );
  }
  assertUniqueEnvNames(
    route.segments.map(({ command }, index) => ({
      command,
      path: commandEnvPath(root.name, route.commandPath.slice(0, index)),
    })),
  );
  return route;
}
