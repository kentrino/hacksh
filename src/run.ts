import type { ArgsSchema } from "./schema.ts";
import { assertValidCommandName, type AnyCommandDef, type CommandDef } from "./command.ts";
import {
  assertUniqueEnvNames,
  commandEnvPath,
  commandEnvPrefix,
  descendCommand,
} from "./environment.ts";
import {
  HackshError,
  HackshExitError,
  HackshPromptError,
  summarizeError,
  HackshUsageError,
} from "./errors.ts";
import { createOutput } from "./command-output.ts";
import { createExec, type ExecContext } from "./exec.ts";
import {
  combinePrinters,
  createFileLogPrinter,
  resolveLogDestinations,
  type LogRunInfo,
} from "./log-file.ts";
import { createLogger, filterLogPrinter, resolveLogLevel } from "./logger.ts";
import { findPackageVersion } from "./package-version.ts";
import {
  parseCommandArgs,
  tokenizedBefore,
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
import { PromptController } from "./prompts.ts";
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

/**
 * Resolve argv to a command without running it and without throwing on an unknown subcommand.
 * Does not check environment-name uniqueness. `resolveCommand` does that after a successful route.
 */
export function resolveCommandRoute(root: AnyCommandDef, rawArgs: readonly string[]): CommandRoute {
  let command = root;
  let remaining = [...rawArgs];
  const parents: CommandRoute["parents"] = [];
  const segments: CommandRoute["segments"] = [];
  const commandPath: string[] = [];

  for (;;) {
    const tokenized = tokenizeCommandArgs(command, remaining);
    const index = command.subCommands
      ? tokenized.tokens.find((token) => token.kind === "positional")?.index
      : undefined;
    const candidates = Object.keys(command.subCommands ?? {});
    if (index === undefined) {
      const segment = { command, rawArgs: remaining, tokenized };
      segments.push(segment);
      return {
        ...segment,
        commandPath,
        parents,
        segments,
        rest: [],
        candidates,
      };
    }
    const key = remaining[index]!;
    const child = command.subCommands?.[key];
    if (!child) {
      return {
        command,
        commandPath,
        parents,
        segments,
        rawArgs: remaining.slice(0, index),
        tokenized: tokenizedBefore(tokenized, index),
        rest: remaining.slice(index),
        unknownToken: key,
        candidates,
      };
    }
    assertValidCommandName(key, "Subcommand name");
    if (child.name !== undefined) assertValidCommandName(child.name, "Command name");
    const prefix = remaining.slice(0, index);
    const segment = { command, rawArgs: prefix, tokenized: tokenizedBefore(tokenized, index) };
    parents.push(segment);
    segments.push(segment);
    command = descendCommand(command, key, child, commandEnvPath(command));
    commandPath.push(key);
    remaining = remaining.slice(index + 1);
  }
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
  return route;
}

async function executeCommand<Data>(
  root: CommandDef<ArgsSchema, Record<string, any>, Data>,
  argv: string[],
  output: PreparedOutput,
  env: ExecContext["env"],
  signal: AbortSignal,
  data: Data,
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

  for (const [index, parent] of resolved.parents.entries()) {
    await parseCommandArgs(
      parent.command,
      parent.rawArgs,
      parent.tokenized,
      argEnv,
      commandEnvPath(parent.command),
      resolved.commandPath.slice(0, index),
    );
  }
  const parsed = await parseCommandArgs(
    resolved.command,
    resolved.rawArgs,
    resolved.tokenized,
    argEnv,
    commandEnvPath(resolved.command),
    resolved.commandPath,
  );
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
  const result = await resolved.command.run({
    command: resolved.command,
    args: parsed.args,
    input: {
      argv: resolved.rawArgs,
      unknown: parsed.extraArgs,
      passthrough: parsed.passthrough,
    },
    output: createOutput(printer),
    logger: createLogger(printer, category),
    prompt: new PromptController({
      interactive: output.interactive,
      input: output.input,
      print: (event) => output.printChecked(event),
      terminal: output.terminal,
      signal,
    }),
    exec: createExec({
      env,
      mode: { format: output.format, interactive: output.interactive },
      print: (event) => printer.print(event),
      terminal: output.terminal,
      signal,
    }),
    signal,
    data,
  });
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
};

export type RunCommandOptions<Data = unknown> = OutputOptions & RunCommandFields & DataOption<Data>;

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
export async function runCommand<Data = unknown>(
  root: CommandDef<ArgsSchema, Record<string, any>, Data>,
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
    );
  } finally {
    await output.drain();
  }
}

export type RunMainOptions<Data = unknown> = OutputOptions & {
  onError?: (error: HackshError) => void | Promise<void>;
  argv?: string[];
  printer?: Printer;
} & DataOption<Data>;

function commandErrorExitCode(error: HackshError): number {
  if (error instanceof HackshExitError) return error.exitCode;
  return error instanceof HackshPromptError && error.reason === "cancelled" ? 130 : 1;
}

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

async function reportCommandError(error: HackshError, output: PrintQueue): Promise<void> {
  if (error instanceof HackshExitError && error.message === "") return;
  await output.printer.print({ type: "error", error: summarizeError(error) });
  if (error instanceof HackshUsageError) {
    await showUsage(error.command, { printer: output.printer, stream: "stderr" });
  }
}

// NoInfer reads `Data` from the command. Inferring it from options would accept a payload for `unknown`.
export async function runMain<Data = unknown>(
  command: CommandDef<ArgsSchema, Record<string, any>, Data>,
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
