import { ownedArgv, tokenizeCommandArgs, type TokenizedCommandArgs } from "./parser.ts";
import { readPositionals, schemaShape } from "@hacksh/schema";
import { assertValidCommandName, findSubcommandEntry, type AnyCommandSpec } from "./command.ts";

interface RoutedCommand<T extends AnyCommandSpec> {
  command: T;
  name: string | undefined;
  allowUnknownArgs: boolean;
  autoPrompt: boolean;
}

export interface CommandSegment<T extends AnyCommandSpec> extends RoutedCommand<T> {
  rawArgs: string[];
  tokenized: TokenizedCommandArgs;
}

export interface CommandRoute<T extends AnyCommandSpec> extends CommandSegment<T> {
  commandPath: readonly string[];
  parents: CommandSegment<T>[];
  segments: CommandSegment<T>[];
  /** Argv not consumed as a completed command segment. Includes `unknownToken` when set. */
  rest: readonly string[];
  unknownToken?: string;
  /** Subcommand keys of `command`, including hidden commands. */
  candidates: readonly string[];
}

interface RouteWalk<T extends AnyCommandSpec> {
  readonly parents: CommandSegment<T>[];
  readonly segments: CommandSegment<T>[];
  readonly commandPath: string[];
}

interface RouteTerminal<T extends AnyCommandSpec> extends RoutedCommand<T> {
  readonly commandPath: readonly string[];
  readonly candidates: readonly string[];
  readonly segment?: CommandSegment<T>;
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

function parsedTokens<T extends AnyCommandSpec>(
  command: T,
  owned: readonly string[],
  acceptVersion: boolean,
): TokenizedCommandArgs {
  return tokenizeCommandArgs(command, owned, [], acceptVersion);
}

function walkCommand<T extends AnyCommandSpec>(
  current: RoutedCommand<T>,
  rawArgs: readonly string[],
  ancestors: readonly T[],
  state: RouteWalk<T>,
): { terminal: RouteTerminal<T>; lifted: string[][] } {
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

  const token = rawArgs[positional.index]!;
  const prefix = tokensBefore(tokenized, positional.index);
  const match = findSubcommandEntry(command, token);
  if (match === undefined) {
    if (command.args && readPositionals(schemaShape(command.args))) {
      return makeTerminal();
    }
    const rawPrefix = rawArgs.slice(0, positional.index);
    return {
      terminal: {
        ...current,
        commandPath: [...state.commandPath],
        candidates,
        unknownToken: token,
        rest: rawArgs.slice(positional.index),
        rawArgs: [...rawPrefix],
        tokenized: tokenizeCommandArgs(command, rawPrefix),
      },
      lifted: liftedArgv(rawArgs, prefix, ancestors.length),
    };
  }

  const { key, command: child } = match;
  assertValidCommandName(key, "Subcommand name");
  if (child.name !== undefined) assertValidCommandName(child.name, "Command name");
  const prefixOwned = ownedArgv(rawArgs, prefix, undefined);
  const segment: CommandSegment<T> = {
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
    autoPrompt: child.autoPrompt ?? current.autoPrompt,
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
export function resolveCommandRoute<T extends AnyCommandSpec>(
  root: T,
  rawArgs: readonly string[],
): CommandRoute<T> {
  const parents: CommandSegment<T>[] = [];
  const segments: CommandSegment<T>[] = [];
  const { terminal } = walkCommand(
    {
      command: root,
      name: root.name,
      allowUnknownArgs: root.allowUnknownArgs ?? false,
      autoPrompt: root.autoPrompt ?? true,
    },
    rawArgs,
    [],
    { parents, segments, commandPath: [] },
  );
  if (terminal.unknownToken !== undefined) {
    return {
      command: terminal.command,
      name: terminal.name,
      allowUnknownArgs: terminal.allowUnknownArgs,
      autoPrompt: terminal.autoPrompt,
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
