import {
  createPlainPrinter,
  resolveTerminalMode,
  type Printer,
  type TerminalInput,
  type TerminalMode,
  type TerminalOutput,
} from "@hacksh/plain-printer";
import { runtimeEnvNames } from "@hacksh/parser";
import type { UI } from "./ui.ts";
import type { AnyCommandDef } from "./command.ts";
import { HackshError, setUsageCommand } from "./errors.ts";
import {
  validateLogLevel,
  parseLogLevelOverride,
  validateLogDestinations,
  validateDestination,
  type LogDestination,
  type LogLevelInput,
} from "@hacksh/logging";

export interface OutputOptions {
  ui?: UI;
  /** Printer for all output. When set, it replaces the built-in pretty output. */
  printer?: Printer;
  /**
   * Minimum log level emitted to the primary output printer. Defaults to `"info"`.
   * Accepts `"warn"` as an alias for `"warning"`.
   * `step` and `success` records emit at `"info"` level (shown at `"info"`, suppressed at `"warning"` and above).
   */
  logLevel?: LogLevelInput;
  /** Additional file or per-run directory log destination(s). */
  log?: LogDestination | readonly LogDestination[];
  env?: Readonly<Record<string, string | undefined>>;
  stdin?: TerminalInput;
  stdout?: TerminalOutput;
  stderr?: TerminalOutput;
}

export function outputMode(options: OutputOptions, env = options.env): TerminalMode {
  return resolveTerminalMode({
    env,
    stdinIsTTY: (options.stdin ?? process.stdin).isTTY === true,
    stdoutIsTTY: (options.stdout ?? process.stdout).isTTY === true,
    stderrIsTTY: (options.stderr ?? process.stderr).isTTY === true,
  });
}

/** Resolve the automatic output policy and select its printer for one operation. */
export function selectOutputPrinter(
  options: OutputOptions,
  override?: Printer,
  resolvedMode?: TerminalMode,
): Printer {
  const stdout = options.stdout ?? process.stdout;
  const stderr = options.stderr ?? process.stderr;
  const mode = resolvedMode ?? outputMode(options);
  if (override) return override;

  if (options.stdout === undefined && options.stderr === undefined) {
    return createPlainPrinter({ color: mode.color });
  }
  return createPlainPrinter({ color: mode.color, stdout, stderr });
}

function readEnvironment(
  env: Readonly<Record<string, string | undefined>>,
  key: string,
): string | undefined {
  try {
    return env[key];
  } catch {
    return undefined;
  }
}

/** Apply command-scoped environment overrides only after validating each configured option. */
export function resolveCommandLogging(
  root: AnyCommandDef,
  options: OutputOptions,
  env: Readonly<Record<string, string | undefined>>,
  prefix: string | undefined,
) {
  let logLevel = validateLogLevel(options.logLevel, "logLevel");
  const names = prefix === undefined ? undefined : runtimeEnvNames(prefix);
  if (names) {
    const value = readEnvironment(env, names.logLevel);
    if (value !== undefined && value !== "") {
      const override = parseLogLevelOverride(value, names.logLevel);
      if ("message" in override)
        throw setUsageCommand(
          new HackshError(override.message, {
            kind: "usage",
            reason: "invalid-environment",
            route: { commandPath: [] },
          }),
          root,
        );
      logLevel = override.level;
    }
  }
  const logDestinations = validateLogDestinations(options.log);
  if (names) {
    const file = readEnvironment(env, names.logFile);
    if (file?.trim()) logDestinations.push(validateDestination({ file }));
    const dir = readEnvironment(env, names.logDir);
    if (dir?.trim()) logDestinations.push(validateDestination({ dir }));
  }
  return { logLevel, logDestinations };
}
