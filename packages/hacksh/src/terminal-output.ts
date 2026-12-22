import { commandReports, type CommandReports } from "./command-reports.ts";
import { filterLogPrinter, combinePrinters, createFileLogPrinter } from "./log-printer.ts";
import { createCommandLogger } from "@hacksh/logging";
import { capabilities } from "./ui-operations.ts";
import { renderingOf } from "./ui-binding.ts";
import { execDisplay, externalUI, invocationPrinter, reports } from "./ui-adapter.ts";
import type { UI } from "./ui.ts";
import { commandEnvPrefix } from "@hacksh/parser";
import {
  createPrintQueue,
  isTerminalExecEvent,
  type NonInteractiveReason,
  type Printer,
  type PrintQueue,
  type TerminalInput,
  type TerminalMode,
  type TerminalOutput,
} from "@hacksh/plain-printer";
import type { InteractivePrinter } from "@hacksh/pretty-printer";
import { createSurface, openLive } from "./ui-context.ts";
import { TerminalLock, type ExecContext } from "@hacksh/runtime";
import type { AnyCommandDef } from "./command.ts";
import { type LogRunInfo } from "@hacksh/logging";
import {
  outputMode,
  resolveCommandLogging,
  selectOutputPrinter,
  type OutputOptions,
} from "./output-policy.ts";

export interface PreparedOutput extends PrintQueue {
  readonly mode: TerminalMode;
  readonly reports: CommandReports;
  readonly ui: UI;
  readonly logger: UI["logger"];
  readonly execDisplay: Pick<ExecContext, "print" | "onCommandEnd">;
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
    signal?: AbortSignal,
  ) => PreparedOutput;
}

export function prepareOutput(
  root: AnyCommandDef,
  options: OutputOptions,
  env: Readonly<Record<string, string | undefined>>,
  signal: AbortSignal = new AbortController().signal,
): PreparedOutput {
  const envPrefix = commandEnvPrefix(root.name);
  const input = options.stdin ?? process.stdin;
  const stdout = options.stdout ?? process.stdout;
  const mode = outputMode(options, env);
  const { logLevel, logDestinations } = resolveCommandLogging(root, options, env, envPrefix);
  let runInfo: LogRunInfo = {
    category: [],
    startedAt: new Date(),
    pid: process.pid,
  };
  const terminal = new TerminalLock();
  const override = invocationPrinter(options, mode);
  const eligible =
    mode.interactive &&
    !override &&
    input === process.stdin &&
    stdout === process.stdout &&
    stdout.isTTY &&
    (options.stderr ?? process.stderr) === process.stderr;
  let interactiveEnabled = eligible;
  let interactivePrinter: InteractivePrinter | undefined;
  let primary = filterLogPrinter(selectOutputPrinter(options, override, mode), logLevel ?? "info");
  const filePrinters = logDestinations.map((destination) =>
    createFileLogPrinter(destination, { runInfo: () => runInfo }),
  );
  const display: Printer = { print: (event) => primary.print(event) };
  const queue = createPrintQueue(combinePrinters([display, ...filePrinters]));
  const external = externalUI(options);
  const rendering = renderingOf(options.ui);
  const colors = rendering?.kind === "plain" ? rendering.options.color : undefined;
  const caps = capabilities(
    mode.interactive,
    !!eligible,
    colors ?? mode.color,
    stdout,
    options.stderr ?? process.stderr,
  );
  let logger = createCommandLogger(queue.printer, []);
  const session = external
    ? { ui: external, settle() {} }
    : createSurface({
        queue,
        logger: () => logger,
        terminal,
        signal,
        input,
        mode,
        capabilities: {
          ...caps,
          get rich() {
            return !!interactiveEnabled;
          },
        },
        flush: () => queue.drain(),
      });
  const ui = session.ui;
  // The legacy printer entry point and test recorder consume semantic CLI events.
  let semantic = options.printer !== undefined;
  const adapted = reports(ui, options, queue.printer);
  const commands = execDisplay(ui, () => queue.drain());
  const startInteractive = async (signal: AbortSignal): Promise<void> => {
    interactivePrinter = await openLive(
      terminal,
      signal,
      mode.color.stderr,
      logLevel === undefined,
      env,
    );
    primary = filterLogPrinter(interactivePrinter, logLevel ?? "trace");
  };
  return {
    mode,
    ui,
    get logger() {
      return logger;
    },
    get reports() {
      return commandReports(semantic ? queue.printer : adapted);
    },
    get printer() {
      return semantic ? queue.printer : adapted;
    },
    get execDisplay(): PreparedOutput["execDisplay"] {
      if (semantic) return { print: (event) => queue.printer.print(event) };
      if (external || rendering?.kind === "custom" || !caps.stderr.isTTY) return commands;
      return {
        ...commands,
        print(event) {
          // Preserve terminal ownership through the queue instead of converting the line to a task or notice.
          if (event.type === "exec-output" && isTerminalExecEvent(event))
            return queue.printChecked(event);
          return commands.print(event);
        },
      };
    },
    printChecked: (event) => queue.printChecked(event),
    async drain() {
      let drainError: unknown;
      let hasDrainError = false;
      try {
        session.settle();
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
    get startInteractive() {
      return interactiveEnabled ? startInteractive : undefined;
    },
    setPrimaryPrinter(printer) {
      interactiveEnabled = false;
      semantic = true;
      primary = filterLogPrinter(printer, logLevel ?? "info");
    },
    async finish(success) {
      await interactivePrinter?.finish(success);
      await external?.flush({ keepLogs: !success });
    },
    setCategory(category) {
      logger = createCommandLogger(queue.printer, category);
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
    output = (invocation.prepare ?? prepareOutput)(root, options, env, signal);
  } catch (error) {
    if (!invocation.onPrepareError) throw error;
    const mode = outputMode(options, env);
    const fallback = selectOutputPrinter(options, invocationPrinter(options, mode), mode);
    const external = externalUI(options);
    if (!external) return invocation.onPrepareError(error, fallback);
    try {
      return await invocation.onPrepareError(error, reports(external, options, fallback));
    } finally {
      await external.flush({ keepLogs: true });
    }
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
