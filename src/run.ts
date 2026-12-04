import { homedir } from "node:os";
import type { ArgsSchema, EmptyArgs } from "./schema.ts";
import {
  assertRootCommandTree,
  assertValidCommandName,
  type AnyCommandDef,
  type CommandDef,
  type ResolvedRootNamedArgs,
} from "./command.ts";
import {
  assertUniqueConfigKeys,
  isLoadedConfig,
  loadConfig,
  type LoadedConfig,
  type LoadConfigOptions,
} from "./config.ts";
import { resolveAppPaths, type AppPaths } from "./paths.ts";
import {
  assertUniqueEnvNames,
  commandEnvPath,
  commandEnvPrefix,
  descendCommand,
} from "./environment.ts";
import { HackshError, HackshUsageError } from "./errors.ts";
import { commandErrorExitCode, reportCommandError } from "./command-error.ts";
import { createOutput } from "./command-output.ts";
import { createExec, runWithExecContext, type Exec, type ExecContext } from "./exec.ts";
import {
  combinePrinters,
  createFileLogPrinter,
  resolveLogDestinations,
  type LogRunInfo,
} from "./log-file.ts";
import { createLogger, filterLogPrinter, resolveLogLevel } from "./logger.ts";
import { findPackageVersion } from "./package-version.ts";
import {
  ownedArgv,
  parseCommandArgs,
  tokenizeCommandArgs,
  type TokenizedCommandArgs,
} from "./parser.ts";
import {
  createPrintQueue,
  resolveOutputMode,
  type OutputFormat,
  type Printer,
  type PrintQueue,
  type TerminalInput,
} from "./printer.ts";
import { PromptController, type Prompter } from "./prompts.ts";
import { POSITIONALS_KEY } from "./schema.ts";
import { createStdin } from "./stdin.ts";
import { TerminalLock } from "./terminal.ts";
import { selectOutputPrinter, type OutputOptions } from "./output.ts";
import { showUsage } from "./usage.ts";

export type { OutputOptions } from "./output.ts";

interface CommandSegment {
  command: AnyCommandDef;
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

interface RouteTerminal {
  readonly command: AnyCommandDef;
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

function parsedTokens(command: AnyCommandDef, owned: readonly string[]): TokenizedCommandArgs {
  return tokenizeCommandArgs(command, owned);
}

function walkCommand(
  command: AnyCommandDef,
  rawArgs: readonly string[],
  ancestors: readonly AnyCommandDef[],
  state: RouteWalk,
): { terminal: RouteTerminal; lifted: string[][] } {
  const tokenized = tokenizeCommandArgs(command, rawArgs, ancestors);
  const positional = command.subCommands
    ? tokenized.tokens.find((token) => token.kind === "positional")
    : undefined;
  const candidates = Object.keys(command.subCommands ?? {});
  if (positional === undefined) {
    const parsed = parsedTokens(command, ownedArgv(rawArgs, tokenized, undefined));
    const segment = {
      command,
      rawArgs: [...rawArgs],
      tokenized: { ...parsed, passthrough: tokenized.passthrough },
    };
    state.segments.push(segment);
    return {
      terminal: { command, commandPath: [...state.commandPath], candidates, segment },
      lifted: liftedArgv(rawArgs, tokenized, ancestors.length),
    };
  }

  const key = rawArgs[positional.index]!;
  const prefix = tokensBefore(tokenized, positional.index);
  const child = command.subCommands?.[key];
  if (!child) {
    const rawPrefix = rawArgs.slice(0, positional.index);
    return {
      terminal: {
        command,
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
    command,
    rawArgs: [...prefixOwned],
    tokenized: parsedTokens(command, prefixOwned),
  };
  state.parents.push(segment);
  state.segments.push(segment);
  state.commandPath.push(key);
  const descended = descendCommand(command, key, child, commandEnvPath(command));
  // Only the root command's options stay visible below it.
  const inherited = ancestors.length === 0 ? [command] : ancestors;
  const childResult = walkCommand(descended, rawArgs.slice(positional.index + 1), inherited, state);
  const owned = [...segment.rawArgs, ...(childResult.lifted[ancestors.length] ?? [])];
  segment.rawArgs = owned;
  segment.tokenized = parsedTokens(command, owned);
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
  const { terminal } = walkCommand(root, [...rawArgs], [], {
    parents,
    segments,
    commandPath: [],
  });
  if (terminal.unknownToken !== undefined) {
    return {
      command: terminal.command,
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

function visibleCommandKeys(command: AnyCommandDef): readonly string[] {
  return Object.entries(command.subCommands ?? {})
    .filter(([, child]) => child.hidden !== true)
    .map(([key]) => key);
}

function resolveCommand(root: AnyCommandDef, rawArgs: string[]): CommandRoute {
  const route = resolveCommandRoute(root, rawArgs);
  if (route.unknownToken !== undefined) {
    throw new HackshUsageError(`Unknown command \`${route.unknownToken}\``, route.command, {
      reason: "unknown-command",
      commandPath: route.commandPath,
      token: route.unknownToken,
      candidates: visibleCommandKeys(route.command),
    });
  }
  assertUniqueEnvNames(
    route.segments.map(({ command }) => ({ command, path: commandEnvPath(command) })),
  );
  assertRootCommandTree(root);
  return route;
}

function namedOptionValues(args: object): Record<string, unknown> {
  const named = { ...(args as Record<string, unknown>) };
  delete named[POSITIONALS_KEY];
  return named;
}

async function executeCommand<Data>(
  root: CommandDef<ArgsSchema, Record<string, any>, Data, any>,
  argv: string[],
  output: PreparedOutput,
  env: ExecContext["env"],
  signal: AbortSignal,
  data: Data,
  hooks?: { prompt?: Prompter; exec?: Exec },
  location: ConfigRunOptions = {},
  fallbackVersion: () => Promise<string | undefined> = async () => undefined,
): Promise<number> {
  const { printer } = output;
  const argEnv = env ?? process.env;
  const resolved = resolveCommand(root, argv);
  if (resolved.segments[0]?.tokenized.version) {
    const version = root.version ?? (await fallbackVersion()) ?? "";
    await printer.print({ type: "version", version });
    return 0;
  }
  if (resolved.segments.some(({ tokenized }) => tokenized.help)) {
    await showUsage(resolved.command, { printer });
    return 0;
  }

  const loadedConfig = await invocationConfig(root, argEnv, location);
  const parseSegment = (
    segment: CommandSegment,
    path: readonly string[],
  ): ReturnType<typeof parseCommandArgs> =>
    parseCommandArgs(
      segment.command,
      segment.rawArgs,
      segment.tokenized,
      argEnv,
      commandEnvPath(segment.command),
      path,
      loadedConfig,
    );
  const rootSegment = resolved.parents[0];
  let rootArgs: Record<string, unknown>;
  let parsed: Awaited<ReturnType<typeof parseCommandArgs>>;
  if (rootSegment === undefined) {
    parsed = await parseSegment(resolved, resolved.commandPath);
    rootArgs = namedOptionValues(parsed.args);
  } else {
    const rootParsed = await parseSegment(rootSegment, []);
    rootArgs = namedOptionValues(rootParsed.args);
    for (let index = 1; index < resolved.parents.length; index += 1) {
      const parent = resolved.parents[index]!;
      await parseSegment(parent, resolved.commandPath.slice(0, index));
    }
    parsed = await parseSegment(resolved, resolved.commandPath);
  }
  if (!resolved.command.run) {
    throw new HackshUsageError("No command specified", resolved.command, {
      reason: "missing-command",
      commandPath: resolved.commandPath,
      candidates: visibleCommandKeys(resolved.command),
    });
  }
  signal.throwIfAborted();
  const category = resolved.segments.flatMap(({ command }) =>
    command.name === undefined ? [] : [command.name],
  );
  output.setCategory(category);
  const stdin = createStdin(output.input, output.terminal, signal);
  let resolvedPaths: AppPaths | undefined;
  const execContext: ExecContext = {
    env,
    mode: { format: output.format, interactive: output.interactive },
    print: (event) => printer.print(event),
    terminal: output.terminal,
    blocksInheritedStdin: () => stdin.blocksInheritedStdin,
    signal,
  };
  const context = {
    command: resolved.command,
    args: parsed.args,
    rootArgs,
    input: {
      argv: resolved.rawArgs,
      unknown: parsed.extraArgs,
      passthrough: parsed.passthrough,
    },
    output: createOutput(printer),
    logger: createLogger(printer, category),
    prompt:
      hooks?.prompt ??
      new PromptController({
        interactive: output.interactive,
        input: output.input,
        print: (event) => output.printChecked(event),
        terminal: output.terminal,
        signal,
      }),
    exec: hooks?.exec ?? createExec(execContext),
    stdin,
    signal,
    data,
    get paths() {
      if (resolvedPaths) return resolvedPaths;
      const name = root.name;
      if (name === undefined) {
        throw new TypeError("Cannot resolve app paths without a root command name");
      }
      resolvedPaths = resolveAppPaths({
        name,
        env: argEnv,
        homeDir: location.homeDir ?? homedir(),
        platform: location.platform ?? process.platform,
      });
      return resolvedPaths;
    },
  };
  // Copying the context must not read paths. A nameless root throws only on an explicit read.
  const pathsDescriptor = Object.getOwnPropertyDescriptor(context, "paths");
  Object.defineProperty(context, "paths", { ...pathsDescriptor, enumerable: false });
  const result = await runWithExecContext(execContext, () => resolved.command.run?.(context));
  if (result === undefined) return 0;
  if (typeof result !== "number" || !Number.isInteger(result) || result < 0 || result > 255) {
    throw new TypeError("Exit code must be an integer from 0 to 255");
  }
  return result;
}

type DataOption<Data> = unknown extends Data
  ? { data?: undefined }
  : undefined extends Data
    ? { data?: Data }
    : { data: Data };

type OptionsArg<O> = {} extends O ? [options?: O] : [options: O];

type RunCommandFields = {
  printer?: Printer;
  signal?: AbortSignal;
  prompt?: Prompter;
  exec?: Exec;
};

export interface ConfigRunOptions {
  /** Project config search starts here. Defaults to `process.cwd()` when config is loaded. */
  cwd?: string;
  /** Home directory used for config search and `ctx.paths`. Defaults to `os.homedir()`. */
  homeDir?: string;
  /** Path style for app directories and config search. Defaults to `process.platform`. */
  platform?: NodeJS.Platform;
  /**
   * Opt in to config files.
   * Omitted means no config file is read. `true` loads them.
   * Pass `LoadedConfig` to supply layers without file I/O.
   */
  config?: true | Omit<LoadConfigOptions, "name"> | LoadedConfig;
}

export type RunCommandOptions<Data = unknown> = OutputOptions &
  RunCommandFields &
  ConfigRunOptions &
  DataOption<Data>;

async function invocationConfig(
  root: AnyCommandDef,
  env: Readonly<Record<string, string | undefined>>,
  location: ConfigRunOptions,
): Promise<LoadedConfig | undefined> {
  const config = location.config;
  if (config === undefined) return undefined;
  if (config !== true && isLoadedConfig(config)) {
    assertUniqueConfigKeys(root);
    return config;
  }
  if (root.name === undefined) {
    throw new TypeError("Cannot load config without a root command name");
  }
  assertUniqueConfigKeys(root);
  const overrides = config === true ? {} : config;
  return loadConfig({
    name: root.name,
    cwd: overrides.cwd ?? location.cwd ?? process.cwd(),
    env: overrides.env ?? env,
    homeDir: overrides.homeDir ?? location.homeDir ?? homedir(),
    platform: overrides.platform ?? location.platform ?? process.platform,
    loaders: overrides.loaders,
  });
}

interface PreparedOutput extends PrintQueue {
  format: OutputFormat;
  interactive: boolean;
  input: TerminalInput;
  terminal: TerminalLock;
  setCategory(category: readonly string[]): void;
}

function prepareOutput(
  root: AnyCommandDef,
  options: OutputOptions & { printer?: Printer },
  env: Readonly<Record<string, string | undefined>>,
): PreparedOutput {
  const envPrefix = commandEnvPrefix(root.name);
  const input = options.stdin ?? process.stdin;
  const mode = resolveOutputMode({
    output: options.output,
    env,
    envPrefix,
    inputIsTTY: input.isTTY,
    outputIsTTY: (options.stdout ?? process.stdout).isTTY,
    errorOutputIsTTY: (options.stderr ?? process.stderr).isTTY,
  });
  const logLevel = resolveLogLevel(options.logLevel, env, envPrefix);
  const logDestinations = resolveLogDestinations(options.log, env, envPrefix);
  let runInfo: LogRunInfo = {
    category: [],
    startedAt: new Date(),
    pid: process.pid,
  };
  const primary = filterLogPrinter(selectOutputPrinter(options, options.printer, mode), logLevel);
  const filePrinters = logDestinations.map((destination) =>
    createFileLogPrinter(destination, { runInfo: () => runInfo }),
  );
  const queue = createPrintQueue(combinePrinters([primary, ...filePrinters]));
  return {
    printer: queue.printer,
    printChecked: (event) => queue.printChecked(event),
    async drain() {
      let drainError: unknown;
      let hasDrainError = false;
      try {
        await queue.drain();
      } catch (error) {
        drainError = error;
        hasDrainError = true;
      }
      let closeError: unknown;
      let hasCloseError = false;
      for (const filePrinter of filePrinters) {
        try {
          await filePrinter.close();
        } catch (error) {
          if (!hasCloseError) {
            closeError = error;
            hasCloseError = true;
          }
        }
      }
      if (hasDrainError) throw drainError;
      if (hasCloseError) throw closeError;
    },
    format: mode.format,
    interactive: mode.interactive,
    input,
    terminal: new TerminalLock(),
    setCategory(category) {
      runInfo = { ...runInfo, category };
    },
  };
}

function invocationData<Data>(options: { data?: Data } | undefined): Data {
  // Callers that require data cannot omit it. Optional data includes undefined.
  return options?.data as Data;
}

// NoInfer reads `Data` from the command. Inferring it from options would accept a payload for `unknown`.
export async function runCommand<
  S extends ArgsSchema = EmptyArgs,
  Children extends Record<string, AnyCommandDef> = Record<string, AnyCommandDef>,
  Data = unknown,
>(
  root: CommandDef<S, Children, Data, ResolvedRootNamedArgs<S>>,
  argv: string[],
  ...[options]: OptionsArg<RunCommandOptions<NoInfer<Data>>>
): Promise<number> {
  const output = prepareOutput(root, options ?? {}, options?.env ?? process.env);
  try {
    return await executeCommand(
      root,
      argv,
      output,
      options?.env,
      options?.signal ?? new AbortController().signal,
      invocationData(options),
      { prompt: options?.prompt, exec: options?.exec },
      {
        cwd: options?.cwd,
        homeDir: options?.homeDir,
        platform: options?.platform,
        config: options?.config,
      },
    );
  } finally {
    await output.drain();
  }
}

export type RunMainOptions<Data = unknown> = OutputOptions &
  ConfigRunOptions & {
    onError?: (error: HackshError) => void | Promise<void>;
    argv?: string[];
    printer?: Printer;
  } & DataOption<Data>;

const SIGNAL_EXIT_CODES = { SIGINT: 130, SIGTERM: 143 } as const;

function listenForExitSignals() {
  const controller = new AbortController();
  let exitCode: number | undefined;
  const listeners = Object.entries(SIGNAL_EXIT_CODES).map(([signal, code]) => {
    const listener = (): void => {
      if (exitCode !== undefined) process.exit(code);
      exitCode = code;
      controller.abort(new DOMException(`Received ${signal}`, "AbortError"));
    };
    process.on(signal, listener);
    return [signal, listener] as const;
  });
  return {
    signal: controller.signal,
    exitCode: () => exitCode,
    release(): void {
      for (const [signal, listener] of listeners) process.removeListener(signal, listener);
    },
  };
}

// NoInfer reads `Data` from the command. Inferring it from options would accept a payload for `unknown`.
export async function runMain<
  S extends ArgsSchema = EmptyArgs,
  Children extends Record<string, AnyCommandDef> = Record<string, AnyCommandDef>,
  Data = unknown,
>(
  command: CommandDef<S, Children, Data, ResolvedRootNamedArgs<S>>,
  ...[options]: OptionsArg<RunMainOptions<NoInfer<Data>>>
): Promise<void> {
  const output = prepareOutput(command, options ?? {}, options?.env ?? process.env);
  const signals = listenForExitSignals();
  let exitCode: number | undefined;
  try {
    try {
      const result = await executeCommand(
        command,
        options?.argv ?? process.argv.slice(2),
        output,
        options?.env,
        signals.signal,
        invocationData(options),
        undefined,
        {
          cwd: options?.cwd,
          homeDir: options?.homeDir,
          platform: options?.platform,
          config: options?.config,
        },
        () => findPackageVersion(process.argv[1]),
      );
      if (result !== 0) exitCode = result;
    } catch (error) {
      const signalExitCode = signals.exitCode();
      if (signalExitCode !== undefined && error === signals.signal.reason) {
        exitCode = signalExitCode;
      } else {
        if (!(error instanceof HackshError)) throw error;
        if (options?.onError) await options.onError(error);
        else await reportCommandError(error, output);
        exitCode = commandErrorExitCode(error);
      }
    }
  } finally {
    try {
      await output.drain();
    } finally {
      signals.release();
    }
  }
  const code = signals.exitCode() ?? exitCode;
  if (code !== undefined) process.exit(code);
  else process.exitCode = 0;
}
