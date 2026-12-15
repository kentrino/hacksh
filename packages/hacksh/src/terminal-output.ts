import { usageSections } from "./usage.ts";
import { commandEnvPrefix } from "@hacksh/parser";
import {
  createPrintQueue,
  resolveTerminalMode,
  type NonInteractiveReason,
  type Printer,
  type PrintQueue,
  type TerminalInput,
  type TerminalMode,
  type TerminalOutput,
} from "@hacksh/printer";
import type { InteractivePrinter, InteractiveTerminal } from "@hacksh/printer/interactive";
import { MouseReports, TerminalLock } from "@hacksh/runtime";
import type { AnyCommandDef } from "./command.ts";
import {
  combinePrinters,
  createFileLogPrinter,
  resolveLogDestinations,
  type LogRunInfo,
} from "./log-file.ts";
import { filterLogPrinter, resolveLogLevel } from "./logger.ts";
import { selectOutputPrinter, type OutputOptions } from "./output-policy.ts";

export interface PreparedOutput extends PrintQueue {
  readonly mode?: TerminalMode;
  onCommandEnd: InteractivePrinter["onCommandEnd"];
  startInteractive?: (signal: AbortSignal) => Promise<void>;
  setPrimaryPrinter?: (printer: Printer) => void;
  finish(success: boolean): Promise<void>;
  interactive: boolean;
  nonInteractiveReason?: NonInteractiveReason;
  input: TerminalInput;
  stdout: TerminalOutput;
  terminal: TerminalLock;
  setCategory(category: readonly string[]): void;
}

export interface PreparedOutputLifecycle<T> {
  readonly signal?: AbortSignal;
  readonly isSuccess?: (result: T) => boolean;
  readonly onPrepareError?: (error: unknown, fallback: Printer) => Promise<T>;
  readonly prepare?: (
    root: AnyCommandDef,
    options: OutputOptions,
    env: Readonly<Record<string, string | undefined>>,
  ) => PreparedOutput;
}

export function prepareOutput(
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
  let interactiveEnabled = eligible;
  let interactivePrinter: InteractivePrinter | undefined;
  let primary = filterLogPrinter(
    selectOutputPrinter(options, options.printer, mode),
    logLevel ?? "info",
  );
  const filePrinters = logDestinations.map((destination) =>
    createFileLogPrinter(destination, { runInfo: () => runInfo }),
  );
  // Explicit --help runs before the live interactive renderer starts.
  const display: Printer = {
    print(event) {
      if (interactiveEnabled && event.type === "usage" && event.stream === "stdout") {
        return import("@hacksh/printer/interactive").then(({ renderHelp }) => {
          const text = renderHelp(
            event.usage,
            usageSections(event.usage, true),
            mode.color.stdout,
            env,
          );
          return primary.print({ type: "output", kind: "text", text: text + "\n" });
        });
      }
      return primary.print(event);
    },
  };
  const queue = createPrintQueue(combinePrinters([display, ...filePrinters]));
  const startInteractive = async (signal: AbortSignal): Promise<void> => {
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
      env,
    );
    primary = filterLogPrinter(interactivePrinter, logLevel ?? "trace");
  };
  return {
    mode,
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
    get startInteractive() {
      return interactiveEnabled ? startInteractive : undefined;
    },
    setPrimaryPrinter(printer) {
      interactiveEnabled = false;
      primary = filterLogPrinter(printer, logLevel ?? "info");
    },
    async finish(success) {
      await interactivePrinter?.finish(success);
    },
    setCategory(category) {
      runInfo = { ...runInfo, category };
    },
  };
}

/**
 * Prepare output, run one operation, and guarantee `drain` then `finish` once each.
 * On preparation failure, delegates once to `onPrepareError` with a fallback printer.
 */
export async function withPreparedOutput<T>(
  root: AnyCommandDef,
  options: OutputOptions & {
    signal?: AbortSignal;
    env?: Readonly<Record<string, string | undefined>>;
  },
  invocation: PreparedOutputLifecycle<T>,
  run: (output: PreparedOutput) => Promise<T>,
): Promise<T> {
  const env = options.env ?? process.env;
  const signal = invocation.signal ?? options.signal;
  let output: PreparedOutput;
  try {
    output = (invocation.prepare ?? prepareOutput)(root, options, env);
  } catch (error) {
    if (!invocation.onPrepareError) throw error;
    const fallback = selectOutputPrinter(options, options.printer);
    return invocation.onPrepareError(error, fallback);
  }
  let success = false;
  try {
    const result = await run(output);
    const resultOk = invocation.isSuccess ? invocation.isSuccess(result) : true;
    success = resultOk && !(signal?.aborted ?? false);
    return result;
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
