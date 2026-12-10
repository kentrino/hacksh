import type { LogDestination } from "./log-file.ts";
import type { LogLevel } from "./logger.ts";
import { createPrettyPrinter } from "./pretty.ts";
import {
  resolveTerminalMode,
  type Printer,
  type TerminalInput,
  type TerminalMode,
  type TerminalOutput,
} from "./printer.ts";

export interface OutputOptions {
  /** Printer for all output. When set, it replaces the built-in pretty output. */
  printer?: Printer;
  /** Minimum log level emitted to the primary output printer. Defaults to "trace". */
  logLevel?: LogLevel;
  /** Additional file or per-run directory log destination(s). */
  log?: LogDestination | readonly LogDestination[];
  env?: Readonly<Record<string, string | undefined>>;
  stdin?: TerminalInput;
  stdout?: TerminalOutput;
  stderr?: TerminalOutput;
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

  if (options.stdout === undefined && options.stderr === undefined) {
    return createPrettyPrinter({ color: mode.color });
  }
  return createPrettyPrinter({ color: mode.color, stdout, stderr });
}
