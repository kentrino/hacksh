import type { LogDestination } from "./log-file.ts";
import type { LogLevel } from "./logger.ts";
import { createPrettyPrinter } from "./pretty.ts";
import {
  createJsonPrinter,
  resolveOutputMode,
  type OutputMode,
  type OutputPreference,
  type Printer,
  type TerminalInput,
  type TerminalOutput,
} from "./printer.ts";

export interface OutputOptions {
  output?: OutputPreference;
  /** Use Unicode presentation symbols in pretty output. Defaults to true. */
  unicode?: boolean;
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
  resolvedMode?: OutputMode,
  envPrefix?: string,
): Printer {
  const stdin = options.stdin ?? process.stdin;
  const stdout = options.stdout ?? process.stdout;
  const stderr = options.stderr ?? process.stderr;
  const mode =
    resolvedMode ??
    resolveOutputMode({
      output: options.output,
      env: options.env,
      envPrefix,
      inputIsTTY: stdin.isTTY,
      outputIsTTY: stdout.isTTY,
      errorOutputIsTTY: stderr.isTTY,
    });
  if (override) return override;
  if (mode.format === "json") return createJsonPrinter({ stdout, stderr });

  const useConsole = options.stdout === undefined && options.stderr === undefined;
  return createPrettyPrinter({
    color: mode.color,
    unicode: options.unicode ?? true,
    stdout: options.stdout ?? (useConsole ? consoleWriter("log", stdout) : stdout),
    stderr: options.stderr ?? (useConsole ? consoleWriter("error", process.stderr) : stderr),
  });
}
