import {
  assertUniqueConfigKeys,
  assertUniqueEnvNames,
  commandEnvPath,
  commandEnvPrefix,
  ownedArgv,
  settleCommandArgs,
  tokenizeCommandArgs,
  type CommandExplanation,
  type LoadedConfig,
  type ResolvedCandidate,
  type ResolvedField,
  type ShadowedValue,
  type TokenizedCommandArgs,
  type ValueExplanation,
} from "@hacksh/parser";
import {
  createPrintQueue,
  resolveTerminalMode,
  type NonInteractiveReason,
  type Printer,
  type PrintQueue,
  type TerminalInput,
  type TerminalOutput,
} from "@hacksh/printer";
import type { InteractivePrinter, InteractiveTerminal } from "@hacksh/printer/interactive";
import {
  createExec,
  createStdin,
  createWait,
  MouseReports,
  PromptController,
  runWithExecContext,
  TerminalLock,
  type Exec,
  type ExecContext,
  type Prompter,
} from "@hacksh/runtime";
import {
  POSITIONALS_KEY,
  readPositionals,
  schemaShape,
  type ArgsSchema,
  type EmptyArgs,
} from "@hacksh/schema";
import {
  assertRootCommandTree,
  assertValidCommandName,
  findSubcommand,
  type AnyCommandDef,
  type BaseCommandContext,
  type CommandContext,
  type CommandDef,
  type RawArgs,
  type RootCommandDef,
  type ResolvedRootNamedArgs,
} from "./command.ts";
import { loadConfig } from "./config.ts";
import { resolveAppPaths } from "./paths.ts";
import {
  attachUsageCommand,
  HackshError,
  HackshExecError,
  HackshPipeError,
  HackshPromptError,
  HackshStdinError,
  HackshUsageError,
  summarizeError,
  summarizeErrors,
  summarizeUnexpectedError,
  type ValidationIssue,
} from "./errors.ts";
import { commandErrorExitCode, reportCommandError } from "./command-error.ts";
import { createOutput } from "./command-output.ts";
import { assertExitCode, isExitCode } from "./exit-code.ts";
import {
  combinePrinters,
  createFileLogPrinter,
  resolveLogDestinations,
  type LogRunInfo,
} from "./log-file.ts";
import { createLogger, filterLogPrinter, resolveLogLevel } from "./logger.ts";
import { resolvePackageVersion } from "./package-version.ts";
import { parseCommandArgs } from "./parser.ts";
import { readPipeContract, readPipeRun } from "./pipe.ts";
import { runPipeCommand } from "./pipe-run.ts";
import { selectOutputPrinter, type OutputOptions } from "./output.ts";
import { renderUsage, showUsage } from "./usage.ts";

interface RoutedCommand {
  command: AnyCommandDef;
  name: string | undefined;
  allowUnknownArgs: boolean;
}

interface CommandSegment extends RoutedCommand {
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

function visibleCommandKeys(command: AnyCommandDef): readonly string[] {
  return Object.entries(command.subCommands ?? {})
    .filter(([, child]) => child.hidden !== true)
    .map(([key]) => key);
}

function resolveCommand(root: AnyCommandDef, rawArgs: readonly string[]): CommandRoute {
  assertRootCommandTree(root);
  const route = resolveCommandRoute(root, rawArgs);
  if (route.unknownToken !== undefined) {
    throw new HackshUsageError(`Unknown command \`${route.unknownToken}\``, {
      command: route.command,
      reason: "unknown-command",
      commandPath: route.commandPath,
      token: route.unknownToken,
      candidates: visibleCommandKeys(route.command),
    });
  }
  assertUniqueEnvNames(
    route.segments.map(({ command }, index) => ({
      command,
      path: commandEnvPath(root.name, route.commandPath.slice(0, index)),
    })),
  );
  return route;
}

function namedOptionValues(args: object): Record<string, unknown> {
  const named = { ...(args as Record<string, unknown>) };
  delete named[POSITIONALS_KEY];
  return named;
}

async function executeCommand<Data>(
  root: CommandDef<ArgsSchema, Record<string, any>, Data, any>,
  argv: readonly string[],
  output: PreparedOutput,
  env: ExecContext["env"],
  signal: AbortSignal,
  data: Data,
  hooks?: { prompt?: Prompter; exec?: Exec },
  location: ConfigRunOptions = {},
  recording?: RecordCollector,
): Promise<number> {
  const { printer } = output;
  const argEnv = env ?? process.env;
  const resolved = resolveCommand(root, argv);
  if (root.version !== undefined && resolved.segments[0]?.tokenized.version) {
    const version =
      root.version === "auto" ? await resolvePackageVersion(process.argv[1]) : root.version;
    await printer.print({ type: "version", version });
    return 0;
  }
  if (resolved.segments.some(({ tokenized }) => tokenized.help)) {
    await showUsage(root, { commandPath: resolved.commandPath, printer });
    return 0;
  }

  const loadedConfig = await invocationConfig(root, argEnv, location);
  const parseSegment = (
    segment: CommandSegment,
    path: readonly string[],
    includePositionals = true,
  ): ReturnType<typeof parseCommandArgs> =>
    parseCommandArgs(
      segment.command,
      segment.rawArgs,
      segment.tokenized,
      argEnv,
      commandEnvPath(root.name, path),
      path,
      loadedConfig,
      segment.allowUnknownArgs,
      includePositionals,
    );
  const rootSegment = resolved.parents[0];
  let rootArgs: Record<string, unknown>;
  let parsed: Awaited<ReturnType<typeof parseCommandArgs>>;
  if (rootSegment === undefined) {
    parsed = await parseSegment(resolved, resolved.commandPath);
    rootArgs = namedOptionValues(parsed.args);
  } else {
    const rootParsed = await parseSegment(rootSegment, [], false);
    rootArgs = namedOptionValues(rootParsed.args);
    for (let index = 1; index < resolved.parents.length; index += 1) {
      const parent = resolved.parents[index]!;
      await parseSegment(parent, resolved.commandPath.slice(0, index), false);
    }
    parsed = await parseSegment(resolved, resolved.commandPath);
  }
  if (!resolved.command.run) {
    throw new HackshUsageError("No command specified", {
      command: resolved.command,
      reason: "missing-command",
      commandPath: resolved.commandPath,
      candidates: visibleCommandKeys(resolved.command),
    });
  }
  signal.throwIfAborted();
  const commandPath = [...resolved.commandPath];
  const category = [...(root.name === undefined ? [] : [root.name]), ...commandPath];
  output.setCategory(category);
  const contract = readPipeContract(resolved.command);
  if (contract === undefined && output.startInteractive) {
    await output.startInteractive(signal);
    signal.throwIfAborted();
  }
  // Aborted by the pipe sink when the downstream reader goes away.
  const brokenPipe = new AbortController();
  const commandSignal =
    contract?.output === undefined ? signal : AbortSignal.any([signal, brokenPipe.signal]);
  // A pipe command without declared input never touches stdin.
  const stdin =
    contract === undefined || contract.input !== undefined
      ? createStdin(output.input, output.terminal, commandSignal, {
          createError: (message, options) => new HackshStdinError(message, options),
        })
      : undefined;
  const execContext: ExecContext = {
    env,
    mode: { interactive: output.interactive },
    print: (event) => printer.print(event),
    onCommandEnd: output.onCommandEnd,
    terminal: output.terminal,
    ...(stdin === undefined ? {} : { blocksInheritedStdin: () => stdin.blocksInheritedStdin }),
    ...(contract?.output === undefined ? {} : { blocksInheritedStdout: () => true }),
    signal: commandSignal,
    createError: (message, options) => new HackshExecError(message, options),
  };
  const base = createBaseContext({
    root,
    command: resolved.command,
    commandPath,
    category,
    args: parsed.args,
    rootArgs,
    rawArgs: {
      argv: resolved.rawArgs,
      unknown: parsed.extraArgs,
      passthrough: parsed.passthrough,
    },
    output,
    execContext,
    ...(hooks?.exec === undefined ? {} : { exec: hooks.exec }),
    signal: commandSignal,
    data,
    env: argEnv,
    location,
  });
  let invoke: () => unknown;
  if (contract === undefined) {
    // Assign onto `base` rather than spreading it, so the lazy `paths` getter survives.
    const context: CommandContext<ArgsSchema, Data> = Object.assign(base, {
      showUsage: (options?: { printer?: Printer; stream?: "stdout" | "stderr" }) =>
        showUsage(root, {
          commandPath,
          printer: options?.printer ?? printer,
          ...(options?.stream === undefined ? {} : { stream: options.stream }),
        }),
      output: createOutput(printer),
      prompt:
        hooks?.prompt ??
        new PromptController({
          interactive: output.interactive,
          ...(output.nonInteractiveReason === undefined
            ? {}
            : { nonInteractiveReason: output.nonInteractiveReason }),
          input: output.input,
          print: (event) => output.printChecked(event),
          terminal: output.terminal,
          signal,
          createError: (message, options) => new HackshPromptError(message, options),
          isPromptError: (error) => error instanceof HackshPromptError,
        }),
      stdin: stdin!,
    });
    invoke = () => resolved.command.run?.(context);
  } else {
    const records = contract.output === undefined ? undefined : recording?.start();
    invoke = () =>
      runPipeCommand({
        contract,
        run: readPipeRun(resolved.command)!,
        base,
        stdin,
        stdout: output.stdout,
        ...(records === undefined ? {} : { records }),
        signal,
        brokenPipe,
      });
  }
  let result: unknown;
  try {
    result = await runWithExecContext(execContext, invoke);
  } catch (error) {
    if (error instanceof HackshUsageError) {
      attachUsageCommand(error, resolved.command, resolved.commandPath);
    }
    throw error;
  }
  if (result === undefined) return 0;
  return assertExitCode(result);
}

interface BaseContextParts<Data> {
  root: AnyCommandDef;
  command: AnyCommandDef;
  commandPath: readonly string[];
  category: readonly string[];
  args: BaseCommandContext<ArgsSchema>["args"];
  rootArgs: unknown;
  rawArgs: RawArgs;
  output: PreparedOutput;
  execContext: ExecContext;
  /** Replaces the `exec` built from `execContext`. */
  exec?: Exec;
  signal: AbortSignal;
  data: Data;
  env: Readonly<Record<string, string | undefined>>;
  location: ConfigRunOptions;
}

/** Build the context fields every command kind shares; never creates stdin, prompt, or output. */
function createBaseContext<Data>(
  parts: BaseContextParts<Data>,
): BaseCommandContext<ArgsSchema, Data> {
  const { root, commandPath, output, signal, location } = parts;
  let resolvedPaths: ReturnType<typeof resolveAppPaths> | undefined;
  return {
    command: parts.command,
    commandPath,
    renderUsage: () => renderUsage(root, { commandPath }),
    args: parts.args,
    rootArgs: parts.rootArgs,
    rawArgs: parts.rawArgs,
    logger: createLogger(output.printer, parts.category),
    wait: createWait({
      interactive: output.interactive,
      print: (event) => output.printChecked(event),
      terminal: output.terminal,
      signal,
    }),
    exec: parts.exec ?? createExec(parts.execContext),
    signal,
    data: parts.data,
    get paths() {
      resolvedPaths ??= resolveAppPaths({
        name: root.name!,
        env: parts.env,
        homeDir: location.homeDir,
        platform: location.platform,
      });
      return resolvedPaths;
    },
  };
}

type DataOption<Data> = unknown extends Data
  ? { data?: undefined }
  : undefined extends Data
    ? { data?: Data }
    : { data: Data };

type OptionsArg<O> = {} extends O ? [options?: O] : [options: O];

type RunCommandFields = {
  signal?: AbortSignal;
  prompt?: Prompter;
  exec?: Exec;
};

export interface ConfigRunOptions {
  /** Home directory used for config search and `ctx.paths`. Defaults to `os.homedir()`. */
  homeDir?: string;
  /** Path style for app directories and config search. Defaults to `process.platform`. */
  platform?: NodeJS.Platform;
  /**
   * Omit or pass `false` to disable config file loading.
   * Pass `true` or `{ cwd }` to load files. The search starts at `process.cwd()` by default.
   * Pass `LoadedConfig` to use preloaded layers without file I/O.
   */
  config?: boolean | LoadedConfig | { cwd?: string };
}

interface ErrorHandlerOption {
  /**
   * Called with each `HackshError` instead of the default report through the printer.
   * The exit code stays the one the default report would use. Other errors, including the
   * `TypeError` for an invalid `run` return value, never reach it.
   */
  onError?: (error: HackshError) => void | Promise<void>;
}

export type ExitCodeCategory = "usage" | "stdin" | "pipe" | "error" | "unexpected";

/**
 * Exit codes by error category for one invocation. Each value must be an integer from 0 to 255.
 * `HackshExitError`, a cancelled prompt (130), and signal interruption are never remapped.
 */
export type ExitCodeOverrides = Partial<Record<ExitCodeCategory, number>>;

interface ExitCodesOption {
  /**
   * Replace the default exit code of an error category: `usage` (2), `stdin` (1, or 2 for "tty"),
   * `pipe` (1), `error` (other `HackshError`, 1), and `unexpected` (non-`HackshError` reported by
   * `runMain`, 1). An invalid value rejects with `TypeError` before output is prepared.
   */
  exitCodes?: ExitCodeOverrides;
}

const EXIT_CODE_CATEGORIES: ReadonlySet<string> = new Set<ExitCodeCategory>([
  "usage",
  "stdin",
  "pipe",
  "error",
  "unexpected",
]);

function validateExitCodes(value: unknown): ExitCodeOverrides {
  if (value === undefined) return {};
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new TypeError("Option `exitCodes` must be an object");
  }
  for (const [key, code] of Object.entries(value)) {
    if (!EXIT_CODE_CATEGORIES.has(key)) {
      throw new TypeError(`Unknown exitCodes category \`${key}\``);
    }
    if (code !== undefined && !isExitCode(code)) {
      throw new TypeError(`exitCodes.${key} must be an integer from 0 to 255`);
    }
  }
  return value as ExitCodeOverrides;
}

export type RunCommandOptions<Data = unknown> = OutputOptions &
  RunCommandFields &
  ConfigRunOptions &
  ErrorHandlerOption &
  ExitCodesOption &
  DataOption<Data>;

export interface ExplainCommandOptions extends ConfigRunOptions {
  readonly env?: Readonly<Record<string, string | undefined>>;
}

function publishShadow(secret: boolean, item: ResolvedCandidate): ShadowedValue {
  if (!item.hasValue) return { source: item.source };
  if (secret) return { source: item.source, redacted: true };
  return { source: item.source, value: item.value };
}

function publishField(field: ResolvedField): ValueExplanation {
  const [adopted, ...rest] = field.candidates;
  const base = {
    name: field.name,
    kind: field.kind,
    ...(field.flag === undefined ? {} : { flag: field.flag }),
    shadowed: rest.map((item) => publishShadow(field.secret, item)),
  };
  if (adopted === undefined) return { ...base, status: "unset" };
  const source = adopted.source;
  const status = source.kind === "default" ? "default" : "set";
  if (field.secret && adopted.hasValue) return { ...base, status, source, redacted: true };
  return { ...base, status, source, value: adopted.value };
}

/**
 * Explain a routed invocation without calling `run`, prompting, or writing output.
 * Config loads with the same rules as `runCommand`. Validation returns `ok: false`.
 */
export async function explainCommand(
  root: RootCommandDef<ArgsSchema, Record<string, any>, any, any>,
  argv: readonly string[],
  options?: ExplainCommandOptions,
): Promise<CommandExplanation> {
  const env = options?.env ?? process.env;
  const resolved = resolveCommand(root, argv);
  const loadedConfig = await invocationConfig(root, env, options ?? {});
  const segments: CommandExplanation["segments"][number][] = [];
  const issues: ValidationIssue[] = [];
  for (const [index, segment] of resolved.segments.entries()) {
    const commandPath = resolved.commandPath.slice(0, index);
    const isTerminal = index === resolved.segments.length - 1;
    const settled = await settleCommandArgs(
      segment.command,
      segment.tokenized,
      env,
      commandEnvPath(root.name, commandPath),
      loadedConfig,
      segment.allowUnknownArgs,
      isTerminal,
    );
    segments.push({
      commandPath,
      values: settled.fields.map(publishField),
    });
    issues.push(...settled.issues);
  }
  const { commandPath } = resolved;
  const [firstIssue, ...remainingIssues] = issues;
  return firstIssue === undefined
    ? { ok: true, commandPath, segments, issues: [] }
    : { ok: false, commandPath, segments, issues: [firstIssue, ...remainingIssues] };
}

async function invocationConfig(
  root: AnyCommandDef,
  env: Readonly<Record<string, string | undefined>>,
  location: ConfigRunOptions,
): Promise<LoadedConfig | undefined> {
  const config = location.config;
  if (config === undefined || config === false) return undefined;
  assertUniqueConfigKeys(root);
  if (config !== true) {
    if (typeof config !== "object" || config === null || Array.isArray(config)) {
      throw new TypeError("Expected a config search options object or loaded config");
    }
    if ("layers" in config) {
      if (!Array.isArray(config.layers)) {
        throw new TypeError("Loaded config must contain a layers array");
      }
      return config;
    }
    if (config.cwd !== undefined && typeof config.cwd !== "string") {
      throw new TypeError("Config option `cwd` must be a string");
    }
  }
  return loadConfig({
    name: root.name!,
    cwd: config === true ? undefined : config.cwd,
    env,
    homeDir: location.homeDir,
    platform: location.platform,
  });
}

interface PreparedOutput extends PrintQueue {
  onCommandEnd: InteractivePrinter["onCommandEnd"];
  startInteractive?: (signal: AbortSignal) => Promise<void>;
  finish(success: boolean): Promise<void>;
  interactive: boolean;
  nonInteractiveReason?: NonInteractiveReason;
  input: TerminalInput;
  stdout: TerminalOutput;
  terminal: TerminalLock;
  setCategory(category: readonly string[]): void;
}

function prepareOutput(
  root: AnyCommandDef,
  options: OutputOptions,
  env: Readonly<Record<string, string | undefined>>,
): PreparedOutput {
  const envPrefix = commandEnvPrefix(root.name);
  const input = options.stdin ?? process.stdin;
  const stdout = options.stdout ?? process.stdout;
  const mode = resolveTerminalMode({
    env,
    stdinIsTTY: input.isTTY,
    stdoutIsTTY: stdout.isTTY,
    stderrIsTTY: (options.stderr ?? process.stderr).isTTY,
  });
  const logLevel = resolveLogLevel(root, options.logLevel, env, envPrefix);
  const logDestinations = resolveLogDestinations(options.log, env, envPrefix);
  let runInfo: LogRunInfo = {
    category: [],
    startedAt: new Date(),
    pid: process.pid,
  };
  const terminal = new TerminalLock();
  const eligible =
    mode.interactive &&
    !options.printer &&
    input === process.stdin &&
    stdout === process.stdout &&
    stdout.isTTY &&
    (options.stderr ?? process.stderr) === process.stderr;
  let interactivePrinter: InteractivePrinter | undefined;
  let primary = filterLogPrinter(
    selectOutputPrinter(options, options.printer, mode),
    logLevel ?? "info",
  );
  const filePrinters = logDestinations.map((destination) =>
    createFileLogPrinter(destination, { runInfo: () => runInfo }),
  );
  const queue = createPrintQueue(
    combinePrinters([{ print: (event) => primary.print(event) }, ...filePrinters]),
  );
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
    interactive: mode.interactive,
    ...(mode.nonInteractiveReason === undefined
      ? {}
      : { nonInteractiveReason: mode.nonInteractiveReason }),
    input,
    stdout,
    terminal,
    onCommandEnd: (id, success) => interactivePrinter?.onCommandEnd(id, success),
    startInteractive: eligible
      ? async (signal) => {
          const { createInteractivePrinter } = await import("@hacksh/printer/interactive");
          signal.throwIfAborted();
          const interactiveTerminal: InteractiveTerminal = {
            get owner() {
              return terminal.owner;
            },
            get onChange() {
              return terminal.onChange;
            },
            set onChange(listener) {
              terminal.onChange = listener;
            },
            startMouseObservation() {
              const mouse = new MouseReports();
              terminal.mouseReports = mouse;
              return mouse.observe;
            },
          };
          interactivePrinter = createInteractivePrinter(
            interactiveTerminal,
            signal,
            mode.color.stderr,
            logLevel === undefined,
            summarizeError,
            env,
          );
          primary = filterLogPrinter(interactivePrinter, logLevel ?? "trace");
        }
      : undefined,
    async finish(success) {
      await interactivePrinter?.finish(success);
    },
    setCategory(category) {
      runInfo = { ...runInfo, category };
    },
  };
}

function invocationData<Data>(options: { data?: Data } | undefined): Data {
  // Callers that require data cannot omit it. Optional data includes undefined.
  return options?.data as Data;
}

interface CommandOutcome {
  exitCode: number;
  error?: HackshError;
  /** Wire values a pipe command with declared output wrote, when records are collected. */
  records?: unknown[];
}

/** Collects pipe records for one invocation. */
interface RecordCollector {
  /** Start collecting and return the array records are pushed to. */
  start(): unknown[];
  readonly records: unknown[] | undefined;
}

function createRecordCollector(): RecordCollector {
  let records: unknown[] | undefined;
  return {
    start() {
      records = [];
      return records;
    },
    get records() {
      return records;
    },
  };
}

function withRecords(
  outcome: CommandOutcome,
  recording: RecordCollector | undefined,
): CommandOutcome {
  const records = recording?.records;
  return records === undefined ? outcome : { ...outcome, records };
}

interface Invocation<Data> {
  env: ExecContext["env"];
  signal: AbortSignal;
  data: Data;
  hooks?: { prompt?: Prompter; exec?: Exec };
  location?: ConfigRunOptions;
  onError?: ErrorHandlerOption["onError"];
  exitCodes: ExitCodeOverrides;
  /** Collect the records a pipe command writes into `CommandOutcome.records`. */
  collectRecords?: boolean;
  /** Report errors that are not `HackshError` and exit with the `unexpected` code instead of rejecting. */
  reportUnexpected?: boolean;
}

async function handleCommandError(
  error: HackshError,
  printer: Printer,
  root: AnyCommandDef,
  invocation: Pick<Invocation<unknown>, "onError" | "exitCodes">,
): Promise<CommandOutcome> {
  // A downstream reader that went away is not reported.
  const disconnected = error instanceof HackshPipeError && error.reason === "disconnected";
  if (!disconnected) {
    if (invocation.onError) await invocation.onError(error);
    else await reportCommandError(error, printer, root);
  }
  return { exitCode: commandErrorExitCode(error, invocation.exitCodes), error };
}

function stackText(error: unknown): string {
  try {
    return error instanceof Error ? (error.stack ?? String(error)) : String(error);
  } catch {
    return "[Unserializable thrown value]";
  }
}

/** Report an error that is not a `HackshError` and keep its stack in a debug log record. */
async function reportUnexpectedError(
  error: unknown,
  printer: Printer,
  root: AnyCommandDef,
  exitCodes: ExitCodeOverrides,
): Promise<CommandOutcome> {
  await printer.print({ type: "error", error: summarizeUnexpectedError(error) });
  const stack = stackText(error);
  await printer.print({
    type: "log",
    record: {
      level: "debug",
      kind: "message",
      category: root.name === undefined ? [] : [root.name],
      message: stack,
      rawMessage: stack,
      properties: { error: summarizeErrors(error) },
      timestamp: Date.now(),
    },
  });
  return { exitCode: exitCodes.unexpected ?? 1 };
}

/** Run a command and convert a thrown `HackshError` into a reported exit code. */
async function invokeCommand<Data>(
  root: CommandDef<ArgsSchema, Record<string, any>, Data, any>,
  argv: readonly string[],
  output: PreparedOutput,
  invocation: Invocation<Data>,
): Promise<CommandOutcome> {
  const recording = invocation.collectRecords ? createRecordCollector() : undefined;
  try {
    const exitCode = await executeCommand(
      root,
      argv,
      output,
      invocation.env,
      invocation.signal,
      invocation.data,
      invocation.hooks,
      invocation.location,
      recording,
    );
    return withRecords({ exitCode }, recording);
  } catch (error) {
    if (error instanceof HackshError) {
      return withRecords(
        await handleCommandError(error, output.printer, root, invocation),
        recording,
      );
    }
    const aborted = invocation.signal.aborted && error === invocation.signal.reason;
    if (!invocation.reportUnexpected || aborted) throw error;
    return withRecords(
      await reportUnexpectedError(error, output.printer, root, invocation.exitCodes),
      recording,
    );
  }
}

/**
 * Prepare output, invoke the command, and drain output. A `HackshError` from output
 * preparation is reported through the fallback printer.
 */
async function invokeWithOutput<Data>(
  root: CommandDef<ArgsSchema, Record<string, any>, Data, any>,
  argv: readonly string[],
  options: OutputOptions,
  invocation: Invocation<Data>,
): Promise<CommandOutcome> {
  let output: PreparedOutput;
  try {
    output = prepareOutput(root, options, options.env ?? process.env);
  } catch (error) {
    const fallback = selectOutputPrinter(options, options.printer);
    if (error instanceof HackshError) {
      return handleCommandError(error, fallback, root, invocation);
    }
    if (!invocation.reportUnexpected) throw error;
    // The log level may be what failed to resolve, so the fallback uses the default level.
    return reportUnexpectedError(
      error,
      filterLogPrinter(fallback, "info"),
      root,
      invocation.exitCodes,
    );
  }
  let success = false;
  try {
    const outcome = await invokeCommand(root, argv, output, invocation);
    success = outcome.exitCode === 0 && !outcome.error && !invocation.signal.aborted;
    return outcome;
  } finally {
    let drained = false;
    try {
      await output.drain();
      drained = true;
    } finally {
      await output.finish(success && drained);
    }
  }
}

/** Run a command through `runCommand`'s error contract and keep the reported error. */
export async function runCommandOutcome<
  S extends ArgsSchema,
  Children extends Record<string, AnyCommandDef>,
  Data,
>(
  root: RootCommandDef<S, Children, Data, ResolvedRootNamedArgs<S>>,
  argv: readonly string[],
  options: RunCommandOptions<NoInfer<Data>> | undefined,
  internal?: { collectRecords?: boolean },
): Promise<CommandOutcome> {
  const exitCodes = validateExitCodes(options?.exitCodes);
  return invokeWithOutput(root, argv, options ?? {}, {
    env: options?.env,
    signal: options?.signal ?? new AbortController().signal,
    data: invocationData(options),
    hooks: { prompt: options?.prompt, exec: options?.exec },
    location: options,
    onError: options?.onError,
    exitCodes,
    ...(internal?.collectRecords ? { collectRecords: true } : {}),
  });
}

// NoInfer reads `Data` from the command. Inferring it from options would accept a payload for `unknown`.
/**
 * Run a command and resolve to its exit code from 0 to 255, reporting a thrown `HackshError`.
 * Rejects with `TypeError` when `run` returns an invalid exit code or `exitCodes` is invalid, and
 * with any other thrown value unchanged; none of these calls `onError`.
 */
export async function runCommand<
  S extends ArgsSchema = EmptyArgs,
  Children extends Record<string, AnyCommandDef> = Record<string, AnyCommandDef>,
  Data = unknown,
>(
  root: RootCommandDef<S, Children, Data, ResolvedRootNamedArgs<S>>,
  argv: readonly string[],
  ...[options]: OptionsArg<RunCommandOptions<NoInfer<Data>>>
): Promise<number> {
  return (await runCommandOutcome(root, argv, options)).exitCode;
}

export type RunMainOptions<Data = unknown> = OutputOptions &
  ConfigRunOptions &
  ErrorHandlerOption &
  ExitCodesOption & {
    argv?: readonly string[];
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
  command: RootCommandDef<S, Children, Data, ResolvedRootNamedArgs<S>>,
  ...[options]: OptionsArg<RunMainOptions<NoInfer<Data>>>
): Promise<void> {
  const exitCodes = validateExitCodes(options?.exitCodes);
  const signals = listenForExitSignals();
  let exitCode: number;
  try {
    ({ exitCode } = await invokeWithOutput(
      command,
      options?.argv ?? process.argv.slice(2),
      options ?? {},
      {
        env: options?.env,
        signal: signals.signal,
        data: invocationData(options),
        location: options,
        onError: options?.onError,
        exitCodes,
        reportUnexpected: true,
      },
    ));
  } catch (error) {
    const signalExitCode = signals.exitCode();
    if (signalExitCode === undefined || error !== signals.signal.reason) throw error;
    exitCode = signalExitCode;
  } finally {
    signals.release();
  }
  const code = signals.exitCode() ?? exitCode;
  if (code !== 0) process.exit(code);
  else process.exitCode = 0;
}
