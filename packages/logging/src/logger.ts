import type { LogKind, LogLevel, LogProperties, LogRecord, Printer } from "@hacksh/printer";
import { summarizeErrors } from "@hacksh/errors";

export type { LogKind, LogLevel, LogProperties, LogRecord };

/** Accepted log level input, including `"warn"` as an alias for `"warning"`. */
export type LogLevelInput = LogLevel | "warn";

export const LOG_LEVELS = [
  "trace",
  "debug",
  "info",
  "warning",
  "error",
  "fatal",
] as const satisfies readonly LogLevel[];

const LOG_LEVEL_RANK: Readonly<Record<LogLevel, number>> = {
  trace: 0,
  debug: 1,
  info: 2,
  warning: 3,
  error: 4,
  fatal: 5,
};

const LOG_KIND_LEVEL = {
  message: undefined,
  step: "info",
  success: "info",
} as const satisfies Readonly<Record<LogKind, LogLevel | undefined>>;

export function isLogLevel(value: unknown): value is LogLevel {
  return typeof value === "string" && Object.hasOwn(LOG_LEVEL_RANK, value);
}

export function meetsLogLevel(level: LogLevel, threshold: LogLevel): boolean {
  return LOG_LEVEL_RANK[level] >= LOG_LEVEL_RANK[threshold];
}

export function formatInvalidValue(value: unknown): string {
  try {
    return String(value);
  } catch {
    return "[Unserializable]";
  }
}

export function parseLogLevel(value: unknown): LogLevel | undefined {
  if (value === "warn") return "warning";
  return isLogLevel(value) ? value : undefined;
}

export function invalidLogLevelMessage(source: string, value: string): string {
  return `Invalid ${source} value ${value}; expected ${LOG_LEVELS.join(", ")} (or warn)`;
}

export function validateLogLevel(value: unknown, source: string): LogLevel | undefined {
  const parsed = parseLogLevel(value);
  if (parsed === undefined && value !== undefined) {
    throw new TypeError(invalidLogLevelMessage(source, formatInvalidValue(value)));
  }
  return parsed;
}

/**
 * Wrap a printer so only log events at or above `minLevel` are forwarded; non-log events always pass through.
 * Accepts `"warn"` as an alias for `"warning"`.
 */
export function filterLogPrinter(printer: Printer, minLevel: LogLevelInput): Printer {
  const threshold: LogLevel = minLevel === "warn" ? "warning" : minLevel;
  if (threshold === "trace") return printer;
  return {
    print(event) {
      if (event.type === "log" && !meetsLogLevel(event.record.level, threshold)) return;
      return printer.print(event);
    },
  };
}

export interface Logger {
  readonly category: readonly string[];
  trace(message: string, properties?: LogProperties): void;
  debug(message: string, properties?: LogProperties): void;
  info(message: string, properties?: LogProperties): void;
  /** Emit a log record at `"warning"` level. */
  warn(message: string, properties?: LogProperties): void;
  error(message: string | Error, properties?: LogProperties): void;
  fatal(message: string | Error, properties?: LogProperties): void;
  /** Emit a `"step"` log record at `"info"` level (shown at `"info"`, suppressed at `"warning"` and above). */
  step(message: string, properties?: LogProperties): void;
  /** Emit a `"success"` log record at `"info"` level (shown at `"info"`, suppressed at `"warning"` and above). */
  success(message: string, properties?: LogProperties): void;
  with(properties: LogProperties): Logger;
  getChild(category: string): Logger;
}

function interpolate(message: string, properties: LogProperties): string {
  return message.replace(/\{([^{}]+)\}/g, (placeholder, key: string) => {
    if (!Object.hasOwn(properties, key)) return placeholder;
    try {
      return String(properties[key]);
    } catch {
      return placeholder;
    }
  });
}

function createBoundLogger(
  printer: Printer,
  category: readonly string[],
  boundProperties: LogProperties,
): Logger {
  function emit(
    level: LogLevel,
    kind: LogKind,
    input: string | Error,
    properties: LogProperties = {},
  ): void {
    const rawMessage = input instanceof Error ? input.message : input;
    const mergedProperties = { ...boundProperties, ...properties };
    if (input instanceof Error) mergedProperties.error = input;
    const summarizedProperties = summarizeErrors(mergedProperties) as LogProperties;

    void printer.print({
      type: "log",
      record: {
        level,
        kind,
        category,
        message: interpolate(rawMessage, mergedProperties),
        rawMessage,
        properties: summarizedProperties,
        timestamp: Date.now(),
      },
    });
  }

  return {
    category,
    trace: (message, properties) => emit("trace", "message", message, properties),
    debug: (message, properties) => emit("debug", "message", message, properties),
    info: (message, properties) => emit("info", "message", message, properties),
    warn: (message, properties) => emit("warning", "message", message, properties),
    error: (message, properties) => emit("error", "message", message, properties),
    fatal: (message, properties) => emit("fatal", "message", message, properties),
    step: (message, properties) => emit(LOG_KIND_LEVEL.step, "step", message, properties),
    success: (message, properties) => emit(LOG_KIND_LEVEL.success, "success", message, properties),
    with: (properties) =>
      createBoundLogger(printer, category, { ...boundProperties, ...properties }),
    getChild: (child) => createBoundLogger(printer, [...category, child], boundProperties),
  };
}

/** Create the logger for one command invocation. */
export function createLogger(printer: Printer, category: readonly string[]): Logger {
  return createBoundLogger(printer, [...category], {});
}
