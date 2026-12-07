import type { LogDestination } from "./log-file.ts";
import type { LogLevel } from "./logger.ts";
import { createPrettyPrinter, type SymbolSet } from "./pretty.ts";
import {
  resolveTerminalMode,
  type Printer,
  type TerminalInput,
  type TerminalMode,
  type TerminalOutput,
} from "./printer.ts";

/** Use the built-in pretty output, or supply a printer. */
export type PrinterChoice =
  | {
      printer?: undefined;
      /** Symbols for the built-in pretty output. Defaults to "unicode". */
      symbols?: SymbolSet;
    }
  | { printer: Printer; symbols?: never };

export type OutputOptions = OutputBaseOptions & PrinterChoice;

interface OutputBaseOptions {
  /** Minimum log level emitted to the primary output printer. Defaults to "trace". */
  logLevel?: LogLevel;
  /** Additional file or per-run directory log destination(s). */
  log?: LogDestination | readonly LogDestination[];
  env?: Readonly<Record<string, string | undefined>>;
  stdin?: TerminalInput;
  stdout?: TerminalOutput;
  stderr?: TerminalOutput;
}

function consoleWriter(method: "log" | "error", stream: TerminalOutput): TerminalOutput {
  return {
    get isTTY() {
      return stream.isTTY;
    },
    get columns() {
      return stream.columns;
    },
    write(text) {
      if (!text.endsWith("\n")) return stream.write(text);
      console[method](text.slice(0, -1));
    },
  };
}

/** Resolve the automatic output policy and select its printer for one operation. */
export function selectOutputPrinter(
  options: OutputOptions,
  override?: Printer,
  resolvedMode?: TerminalMode,
): Printer {
  const stdin = options.stdin ?? process.stdin;
  const stdout = options.stdout ?? process.stdout;
  const stderr = options.stderr ?? process.stderr;
  const mode =
    resolvedMode ??
    resolveTerminalMode({
      env: options.env,
      stdinIsTTY: stdin.isTTY,
      stdoutIsTTY: stdout.isTTY,
      stderrIsTTY: stderr.isTTY,
    });
  if (override) return override;

  const useConsole = options.stdout === undefined && options.stderr === undefined;
  return createPrettyPrinter({
    color: mode.color,
    symbols: options.symbols ?? "unicode",
    stdout: options.stdout ?? (useConsole ? consoleWriter("log", stdout) : stdout),
    stderr: options.stderr ?? (useConsole ? consoleWriter("error", process.stderr) : stderr),
  });
}
