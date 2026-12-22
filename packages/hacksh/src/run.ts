import { selectDisplay } from "./command-reports.ts";
import type { LoadedConfig } from "@hacksh/parser";
import type { Printer, TerminalMode } from "@hacksh/plain-printer";
import type { Exec, Prompter } from "@hacksh/runtime";
import type { ArgsSchema, EmptyArgs } from "@hacksh/schema";
import type { AnyCommandDef, ResolvedRootNamedArgs, RootCommandDef } from "./command.ts";
import type { HackshError } from "./errors.ts";
import { explainCommand } from "./explain.ts";
import {
  invocationData,
  invokeWithOutput,
  runCommandOutcome,
  validateExitCodes,
} from "./invocation.ts";
import type { UI } from "./ui.ts";
import type { OutputOptions } from "./output-policy.ts";
import { resolveCommandRoute, type CommandRoute } from "./route.ts";

export { explainCommand, resolveCommandRoute, runCommandOutcome };
export type { CommandRoute };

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
 * `exit` errors (`detail.kind === "exit"`), a cancelled prompt (130), and signal interruption are never remapped.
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

export interface PrinterSelectionContext<RootArgs = Record<string, unknown>> {
  readonly rootArgs: RootArgs;
  readonly mode: TerminalMode;
}

/**
 * Synchronously select a primary printer from validated root options and the resolved terminal
 * mode. Return `undefined` to keep automatic output selection (including interactive mode).
 */
export type PrinterSelector<RootArgs = Record<string, unknown>> = (
  context: PrinterSelectionContext<RootArgs>,
) => Printer | undefined;

type PrinterSelectionOptions<RootArgs> =
  | {
      /** Use a fresh invocation of the supplied UI, with command-scoped I/O and logging. */
      ui: UI;
      printer?: never;
      selectPrinter?: never;
    }
  | {
      ui?: never;
      /** Printer for all output. When set, it replaces the built-in pretty output. */
      printer?: Printer;
      selectPrinter?: never;
    }
  | {
      ui?: never;
      printer?: never;
      /**
       * Select a primary printer synchronously after all root and subcommand arguments validate,
       * before interactive output or the command handler starts. Not called for `--help`,
       * `--version`, or routing/validation failures. Return `undefined` to keep automatic
       * output selection (including interactive mode).
       */
      selectPrinter?: PrinterSelector<RootArgs>;
    };

export type RunCommandOptions<Data = unknown, RootArgs = Record<string, unknown>> = Omit<
  OutputOptions,
  "printer" | "ui"
> &
  PrinterSelectionOptions<RootArgs> &
  RunCommandFields &
  ConfigRunOptions &
  ErrorHandlerOption &
  ExitCodesOption &
  DataOption<Data>;

export interface ExplainCommandOptions extends ConfigRunOptions {
  readonly env?: Readonly<Record<string, string | undefined>>;
}

// NoInfer reads `Data` and root args from the command. Inferring them from options would accept a
// payload for `unknown` or widen the root schema from `selectPrinter`.
/**
 * Run a command and resolve to its exit code from 0 to 255, reporting a thrown `HackshError`.
 * Rejects with `TypeError` when `run` returns an invalid exit code, `exitCodes` is invalid, or
 * multiple UI/printer options are combined (or `selectPrinter` is not a function), and with any
 * other thrown value unchanged; none of these calls `onError`. When `selectPrinter` is set, it runs
 * synchronously once after all command arguments validate and before interactive output or the
 * handler starts (never for `--help`, `--version`, or routing/validation failures).
 */
export async function runCommand<
  S extends ArgsSchema = EmptyArgs,
  Children extends Record<string, AnyCommandDef> = Record<string, AnyCommandDef>,
  Data = unknown,
>(
  root: RootCommandDef<S, Children, Data, ResolvedRootNamedArgs<S>>,
  argv: readonly string[],
  ...[options]: OptionsArg<RunCommandOptions<NoInfer<Data>, NoInfer<ResolvedRootNamedArgs<S>>>>
): Promise<number> {
  return (await runCommandOutcome(root, argv, options)).exitCode;
}

export type RunMainOptions<Data = unknown, RootArgs = Record<string, unknown>> = Omit<
  OutputOptions,
  "printer" | "ui"
> &
  PrinterSelectionOptions<RootArgs> &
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

// NoInfer reads `Data` and root args from the command. Inferring them from options would accept a
// payload for `unknown` or widen the root schema from `selectPrinter`.
/**
 * Run a command as a CLI entry point, reading `process.argv` by default and applying the exit code.
 * Rejects with `TypeError` when `exitCodes` is invalid or multiple UI/printer options are
 * combined (or `selectPrinter` is not a function). When `selectPrinter` is set, it runs
 * synchronously once after all command arguments validate and before interactive output or the
 * handler starts (never for `--help`, `--version`, or routing/validation failures).
 */
export async function runMain<
  S extends ArgsSchema = EmptyArgs,
  Children extends Record<string, AnyCommandDef> = Record<string, AnyCommandDef>,
  Data = unknown,
>(
  command: RootCommandDef<S, Children, Data, ResolvedRootNamedArgs<S>>,
  ...[options]: OptionsArg<RunMainOptions<NoInfer<Data>, NoInfer<ResolvedRootNamedArgs<S>>>>
): Promise<void> {
  const exitCodes = validateExitCodes(options?.exitCodes);
  const select = selectDisplay(options);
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
        ...(select === undefined ? {} : { select }),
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
