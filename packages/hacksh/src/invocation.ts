import { commandEnvPath, resolveArgLayers, tokenizeCommandArgs } from "@hacksh/parser";
import { resolveTerminalMode, type Printer } from "@hacksh/plain-printer";
import {
  createExec,
  createStdin,
  createWait,
  PromptController,
  type Exec,
  type ExecContext,
  type Prompter,
  type WaitContext,
} from "@hacksh/runtime";
import { POSITIONALS_KEY, type ArgsSchema } from "@hacksh/schema";
import type {
  AnyCommandDef,
  BaseCommandContext,
  CommandContext,
  CommandDef,
  RawArgs,
  ResolvedRootNamedArgs,
  RootCommandDef,
} from "./command.ts";
import { isAutoPromptEligible, pickSubcommand, promptMissingArgs } from "./auto-prompt.ts";
import { commandErrorExitCode, reportCommandError } from "./command-error.ts";
import { createOutput } from "./command-output.ts";
import {
  handleCompleteInvocation,
  isBuiltinCompletionCommand,
  withCompletionSupport,
} from "./completion.ts";
import { runWithInvocationContext } from "@hacksh/context";
import {
  attachUsageCommand,
  HackshError,
  setUsageCommand,
  summarizeErrors,
  summarizeUnexpectedError,
} from "./errors.ts";
import { assertExitCode, isExitCode } from "./exit-code.ts";
import { invocationConfig } from "./explain.ts";
import { createCommandLogger } from "@hacksh/logging";
import { filterLogPrinter } from "./log-printer.ts";
import type { OutputOptions } from "./output-policy.ts";
import { resolvePackageVersion } from "./package-version.ts";
import { parseCommandArgs } from "./parser.ts";
import { resolveAppPaths } from "@hacksh/config";
import { readPipeCommand } from "./pipe.ts";
import { runPipeCommand } from "@hacksh/pipe";
import { resolveCommand, visibleCommandKeys, type CommandSegment } from "./route.ts";
import type {
  ConfigRunOptions,
  ExitCodeCategory,
  ExitCodeOverrides,
  PrinterSelector,
  RunCommandOptions,
} from "./run.ts";
import { withPreparedOutput, type PreparedOutput } from "./terminal-output.ts";
import { renderUsage, showUsage } from "./usage.ts";

const EXIT_CODE_CATEGORIES: ReadonlySet<string> = new Set<ExitCodeCategory>([
  "usage",
  "stdin",
  "pipe",
  "error",
  "unexpected",
]);

export function validateExitCodes(value: unknown): ExitCodeOverrides {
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

export function validateSelectPrinter(
  options: { printer?: unknown; selectPrinter?: unknown } | undefined,
): PrinterSelector<any> | undefined {
  if (options === undefined) return undefined;
  if (options.printer !== undefined && options.selectPrinter !== undefined) {
    throw new TypeError("Options `printer` and `selectPrinter` cannot both be set");
  }
  if (options.selectPrinter !== undefined && typeof options.selectPrinter !== "function") {
    throw new TypeError("Option `selectPrinter` must be a function");
  }
  return options.selectPrinter as PrinterSelector<any> | undefined;
}

export function invocationData<Data>(options: { data?: Data } | undefined): Data {
  // Callers that require data cannot omit it. Optional data includes undefined.
  return options?.data as Data;
}

export interface CommandOutcome {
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

export interface Invocation<Data> {
  env: ExecContext["env"];
  signal: AbortSignal;
  data: Data;
  hooks?: { prompt?: Prompter; exec?: Exec };
  location?: ConfigRunOptions;
  onError?: (error: HackshError) => void | Promise<void>;
  exitCodes: ExitCodeOverrides;
  selectPrinter?: PrinterSelector<any>;
  /** Collect the records a pipe command writes into `CommandOutcome.records`. */
  collectRecords?: boolean;
  /** Report errors that are not `HackshError` and exit with the `unexpected` code instead of rejecting. */
  reportUnexpected?: boolean;
}

function namedOptionValues(args: object): Record<string, unknown> {
  const named = { ...(args as Record<string, unknown>) };
  delete named[POSITIONALS_KEY];
  return named;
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
  waitContext: WaitContext;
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
    logger: createCommandLogger(output.printer, parts.category),
    wait: createWait(parts.waitContext),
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
  selectPrinter?: PrinterSelector<any>,
): Promise<number> {
  const { printer } = output;
  const argEnv = env ?? process.env;
  let effectiveArgv: readonly string[] = argv;
  let resolved = resolveCommand(root, effectiveArgv);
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

  let sharedPrompter: Prompter | undefined;
  const getPrompter = (): Prompter => {
    sharedPrompter ??=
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
      });
    return sharedPrompter;
  };

  while (
    !resolved.command.run &&
    resolved.segments.every((segment) => segment.rawArgs.length === 0) &&
    isAutoPromptEligible(output, resolved.autoPrompt) &&
    visibleCommandKeys(resolved.command).length > 0
  ) {
    const picked = await pickSubcommand(root, resolved, getPrompter());
    effectiveArgv = [...effectiveArgv, picked];
    resolved = resolveCommand(root, effectiveArgv);
  }

  const isBuiltinCompletion = isBuiltinCompletionCommand(resolved.command);
  const loadedConfig = isBuiltinCompletion
    ? undefined
    : await invocationConfig(root, argEnv, location);
  const parseSegment = (
    segment: CommandSegment,
    path: readonly string[],
    includePositionals = true,
    overrides?: {
      readonly rawArgs?: readonly string[];
      readonly tokenized?: CommandSegment["tokenized"];
      readonly positionalOverrides?: ReadonlyMap<number, string>;
    },
  ): ReturnType<typeof parseCommandArgs> =>
    parseCommandArgs(segment.command, overrides?.rawArgs ?? segment.rawArgs, {
      tokenized: overrides?.tokenized ?? segment.tokenized,
      sources: {
        env: argEnv,
        envPath: commandEnvPath(root.name, path),
        config: loadedConfig,
      },
      commandPath: path,
      allowUnknownArgs: segment.allowUnknownArgs,
      includePositionals,
      ancestors: path.length === 0 ? [] : [root],
      builtins: { help: true, version: path.length === 0 && root.version !== undefined },
      positionalOverrides: overrides?.positionalOverrides,
    });
  const resolveTerminalOverrides = async (): Promise<
    | {
        readonly rawArgs: readonly string[];
        readonly tokenized: CommandSegment["tokenized"];
        readonly positionalOverrides?: ReadonlyMap<number, string>;
      }
    | undefined
  > => {
    if (
      !resolved.command.run ||
      !resolved.command.args ||
      !resolved.segments.every((segment) => segment.rawArgs.length === 0) ||
      !isAutoPromptEligible(output, resolved.autoPrompt)
    ) {
      return undefined;
    }
    const path = resolved.commandPath;
    const ancestors = path.length === 0 ? [] : [root];
    const acceptVersion = path.length === 0 && root.version !== undefined;
    const layers = resolveArgLayers(resolved.command, resolved.tokenized, {
      sources: {
        env: argEnv,
        envPath: commandEnvPath(root.name, path),
        config: loadedConfig,
      },
      allowUnknownArgs: resolved.allowUnknownArgs,
      includePositionals: true,
      ancestors,
      builtins: { help: true, version: acceptVersion },
    });
    const autoResult = await promptMissingArgs(resolved.command, layers, getPrompter());
    if (autoResult.kind !== "collected") return undefined;
    return {
      rawArgs: autoResult.argv,
      tokenized: tokenizeCommandArgs(resolved.command, autoResult.argv, ancestors, acceptVersion),
      ...(autoResult.positionalOverrides.size > 0
        ? { positionalOverrides: autoResult.positionalOverrides }
        : {}),
    };
  };
  const rootSegment = resolved.parents[0];
  let rootArgs: Record<string, unknown>;
  let parsed: Awaited<ReturnType<typeof parseCommandArgs>>;
  if (rootSegment === undefined) {
    const overrides = await resolveTerminalOverrides();
    parsed = await parseSegment(resolved, resolved.commandPath, true, overrides);
    rootArgs = namedOptionValues(parsed.args);
  } else if (isBuiltinCompletion) {
    rootArgs = {};
    parsed = await parseSegment(resolved, resolved.commandPath, true);
  } else {
    const rootParsed = await parseSegment(rootSegment, [], false);
    rootArgs = namedOptionValues(rootParsed.args);
    for (let index = 1; index < resolved.parents.length; index += 1) {
      const parent = resolved.parents[index]!;
      await parseSegment(parent, resolved.commandPath.slice(0, index), false);
    }
    const overrides = await resolveTerminalOverrides();
    parsed = await parseSegment(resolved, resolved.commandPath, true, overrides);
  }
  const pipeCommand = readPipeCommand(resolved.command);
  if (!resolved.command.run) {
    throw setUsageCommand(
      new HackshError("No command specified", {
        kind: "usage",
        reason: "missing-command",
        route: {
          commandPath: resolved.commandPath,
          candidates: visibleCommandKeys(resolved.command),
        },
      }),
      resolved.command,
    );
  }
  signal.throwIfAborted();
  const commandPath = [...resolved.commandPath];
  const category = [...(root.name === undefined ? [] : [root.name]), ...commandPath];
  output.setCategory(category);
  if (selectPrinter && !isBuiltinCompletion) {
    const mode =
      output.mode ??
      resolveTerminalMode({
        env: argEnv,
        stdinIsTTY: output.input.isTTY,
        stdoutIsTTY: output.stdout.isTTY,
        stderrIsTTY: output.interactive,
      });
    const selected = selectPrinter({ rootArgs, mode });
    if (selected !== undefined) output.setPrimaryPrinter?.(selected);
  }
  const contract = pipeCommand?.contract;
  if (contract === undefined && !isBuiltinCompletion && output.startInteractive) {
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
      ? createStdin(output.input, output.terminal, commandSignal)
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
  };
  const waitContext: WaitContext = {
    interactive: output.interactive,
    print: (event) => output.printChecked(event),
    terminal: output.terminal,
    signal: commandSignal,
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
    waitContext,
    ...(hooks?.exec === undefined ? {} : { exec: hooks.exec }),
    signal: commandSignal,
    data,
    env: argEnv,
    location,
  });
  let invoke: () => unknown;
  if (pipeCommand === undefined) {
    // Assign onto `base` rather than spreading it, so the lazy `paths` getter survives.
    const context: CommandContext<ArgsSchema, Data> = Object.assign(base, {
      showUsage: (options?: { printer?: Printer; stream?: "stdout" | "stderr" }) =>
        showUsage(root, {
          commandPath,
          printer: options?.printer ?? printer,
          ...(options?.stream === undefined ? {} : { stream: options.stream }),
        }),
      output: createOutput(printer),
      prompt: getPrompter(),
      stdin: stdin!,
    });
    invoke = () => resolved.command.run?.(context);
  } else {
    const records = pipeCommand.contract.output === undefined ? undefined : recording?.start();
    invoke = () =>
      runPipeCommand({
        contract: pipeCommand.contract,
        invoke: (fields) => pipeCommand.run(Object.assign(base, fields)),
        stdin,
        stdout: output.stdout,
        ...(records === undefined ? {} : { records }),
        signal,
        brokenPipe,
      });
  }
  let result: unknown;
  try {
    result = await runWithInvocationContext(
      {
        logger: base.logger,
        signal: base.signal,
        exec: base.exec,
        wait: base.wait,
      },
      {
        execContext,
        waitContext,
        customExec: hooks?.exec !== undefined,
      },
      invoke,
    );
  } catch (error) {
    if (error instanceof HackshError) {
      attachUsageCommand(error, resolved.command, resolved.commandPath);
    }
    throw error;
  }
  if (result === undefined) return 0;
  return assertExitCode(result);
}

async function handleCommandError(
  error: HackshError,
  printer: Printer,
  root: AnyCommandDef,
  invocation: Pick<Invocation<unknown>, "onError" | "exitCodes">,
): Promise<CommandOutcome> {
  // A downstream reader that went away is not reported.
  const disconnected = error.detail.kind === "pipe" && error.detail.reason === "disconnected";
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
export async function invokeCommand<Data>(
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
      invocation.selectPrinter,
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
export function invokeWithOutput<Data>(
  root: CommandDef<ArgsSchema, Record<string, any>, Data, any>,
  argv: readonly string[],
  options: OutputOptions,
  invocation: Invocation<Data>,
): Promise<CommandOutcome> {
  const effectiveRoot = withCompletionSupport(root);
  if (effectiveRoot.completion === true && argv[0] === "__complete") {
    const exitCode = handleCompleteInvocation(effectiveRoot, argv, options);
    return Promise.resolve({ exitCode });
  }
  return withPreparedOutput(
    effectiveRoot,
    options,
    {
      signal: invocation.signal,
      isSuccess: (outcome) => outcome.exitCode === 0 && !outcome.error,
      onPrepareError: (error, fallback) => {
        if (error instanceof HackshError) {
          return handleCommandError(error, fallback, effectiveRoot, invocation);
        }
        if (!invocation.reportUnexpected) throw error;
        // The log level may be what failed to resolve, so the fallback uses the default level.
        return reportUnexpectedError(
          error,
          filterLogPrinter(fallback, "info"),
          effectiveRoot,
          invocation.exitCodes,
        );
      },
    },
    (output) => invokeCommand(effectiveRoot, argv, output, invocation),
  );
}

/** Run a command through `runCommand`'s error contract and keep the reported error. */
export async function runCommandOutcome<
  S extends ArgsSchema,
  Children extends Record<string, AnyCommandDef>,
  Data,
>(
  root: RootCommandDef<S, Children, Data, ResolvedRootNamedArgs<S>>,
  argv: readonly string[],
  options: RunCommandOptions<NoInfer<Data>, any> | undefined,
  internal?: { collectRecords?: boolean },
): Promise<CommandOutcome> {
  const exitCodes = validateExitCodes(options?.exitCodes);
  const selectPrinter = validateSelectPrinter(options);
  return invokeWithOutput(root, argv, options ?? {}, {
    env: options?.env,
    signal: options?.signal ?? new AbortController().signal,
    data: invocationData(options),
    hooks: { prompt: options?.prompt, exec: options?.exec },
    location: options,
    onError: options?.onError,
    exitCodes,
    ...(selectPrinter === undefined ? {} : { selectPrinter }),
    ...(internal?.collectRecords ? { collectRecords: true } : {}),
  });
}
