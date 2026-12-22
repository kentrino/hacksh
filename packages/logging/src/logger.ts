import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import type {
  LogKind,
  LogLevel,
  LogProperties,
  LogRecord,
  LogPrinter,
  LogPrintEvent,
} from "@hacksh/logger-contract";
import { LogQueue } from "./log-queue.ts";
import { summarizeErrors } from "@hacksh/errors";

export type { LogKind, LogLevel, LogProperties, LogRecord, LogPrinter, LogPrintEvent };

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

class LevelFilter implements LogPrinter {
  readonly target: LogPrinter;
  readonly threshold: LogLevel;
  constructor(printer: LogPrinter, threshold: LogLevel) {
    this.target = printer;
    this.threshold = threshold;
  }
  print(event: LogPrintEvent) {
    if (meetsLogLevel(event.record.level, this.threshold)) return this.target.print(event);
  }
}

/**
 * Forward log events at or above `minLevel`.
 * Accepts `"warn"` as an alias for `"warning"`.
 */
export function filterLogPrinter(printer: LogPrinter, minLevel: LogLevelInput): LogPrinter {
  const threshold: LogLevel = minLevel === "warn" ? "warning" : minLevel;
  if (threshold === "trace") return printer;
  if (printer instanceof LevelFilter) {
    if (meetsLogLevel(printer.threshold, threshold)) return printer;
    return new LevelFilter(printer.target, threshold);
  }
  return new LevelFilter(printer, threshold);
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
  /** Create a persistent child scope without changing the category. */
  group(name: string): Logger;
  /** Time the callback, returning its result or rethrowing its failure. */
  step<T>(name: string, run: () => T): Promise<Awaited<T>>;
  /** Emit a single step at info level. */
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

type Path = NonNullable<LogRecord["scope"]>;
interface ActiveStep {
  printer: LogPrinter;
  owner: Path;
  path: Path;
  parent?: ActiveStep;
  closed: boolean;
}
const active = new AsyncLocalStorage<ActiveStep>();

// Read the current async step at the point a UI task starts.
const targets = new WeakMap<Logger, LogPrinter>();
export function loggerPath(logger: Logger): Path {
  const printer = targets.get(logger);
  for (let step = active.getStore(); step; step = step.parent) {
    if (step.printer === printer && !step.closed) return step.path;
  }
  return [];
}

function createBoundLogger(
  printer: LogPrinter,
  category: readonly string[],
  boundProperties: LogProperties,
  owner: Path = [],
): Logger {
  function currentPath(): Path {
    for (let step = active.getStore(); step; step = step.parent) {
      if (step.owner === owner && !step.closed) return step.path;
    }
    return owner;
  }

  function emit(
    level: LogLevel,
    kind: LogKind,
    input: string | Error,
    properties: LogProperties = {},
    branch?: LogRecord["branch"],
    scope = currentPath(),
  ): void {
    const rawMessage = input instanceof Error ? input.message : input;
    const mergedProperties = { ...boundProperties, ...properties };
    if (input instanceof Error) mergedProperties.error = input;
    const summarizedProperties = summarizeErrors(mergedProperties) as LogProperties;

    void printer.print({
      type: "log",
      record: {
        ...(scope.length && { scope }),
        ...(branch && { branch }),
        level,
        kind,
        category,
        message: branch ? rawMessage : interpolate(rawMessage, mergedProperties),
        rawMessage,
        properties: summarizedProperties,
        timestamp: Date.now(),
      },
    });
  }

  function step<T>(name: string, run: () => T): Promise<Awaited<T>>;
  function step(name: string, properties?: LogProperties): void;
  function step<T>(name: string, value?: LogProperties | (() => T)) {
    if (typeof value !== "function") return emit(LOG_KIND_LEVEL.step, "step", name, value);
    const scope = currentPath();
    const id = randomUUID();
    const state: ActiveStep = {
      printer,
      owner,
      path: [...scope, { id, name }],
      parent: active.getStore(),
      closed: false,
    };
    const start = performance.now();
    emit("info", "step", name, {}, { type: "step-start", id }, scope);
    return active.run(state, async () => {
      let success = false;
      try {
        const result = await value();
        success = true;
        return result;
      } finally {
        state.closed = true;
        emit(
          success ? "info" : "error",
          "step",
          name,
          {},
          {
            type: "step-end",
            id,
            success,
            durationMs: Math.round(performance.now() - start),
          },
          scope,
        );
      }
    });
  }

  const logger: Logger = {
    category,
    trace: (message, properties) => emit("trace", "message", message, properties),
    debug: (message, properties) => emit("debug", "message", message, properties),
    info: (message, properties) => emit("info", "message", message, properties),
    warn: (message, properties) => emit("warning", "message", message, properties),
    error: (message, properties) => emit("error", "message", message, properties),
    fatal: (message, properties) => emit("fatal", "message", message, properties),
    step,
    group(name) {
      const id = randomUUID();
      const scope = currentPath();
      emit("info", "step", name, {}, { type: "group", id }, scope);
      return createBoundLogger(printer, category, boundProperties, [...scope, { id, name }]);
    },
    success: (message, properties) => emit(LOG_KIND_LEVEL.success, "success", message, properties),
    with: (properties) =>
      createBoundLogger(printer, category, { ...boundProperties, ...properties }, owner),
    getChild: (child) => createBoundLogger(printer, [...category, child], boundProperties, owner),
  };
  targets.set(logger, printer);
  return logger;
}

/** The root owns the queue shared by every derived logger. */
export interface StandaloneLogger extends Logger {
  /** Wait for submitted writes and reject with the first output failure, if any. */
  flush(): Promise<void>;
}

export function createLogger(
  printer: LogPrinter,
  category: readonly string[] = [],
): StandaloneLogger {
  // Apply filters before submission so a file's close() sees all accepted records.
  const target = printer instanceof LevelFilter ? printer.target : printer;
  const queue =
    target instanceof LogQueue
      ? target
      : new LogQueue((event) => target.print(event), target.flush?.bind(target));
  const submit: LogPrinter = { print: (event) => queue.submit(event) };
  const logger = createBoundLogger(
    printer instanceof LevelFilter ? new LevelFilter(submit, printer.threshold) : submit,
    [...category],
    {},
  );
  return { ...logger, flush: () => queue.flush() };
}

/** The CLI already queues logs together with all other output. */
export function createCommandLogger(printer: LogPrinter, category: readonly string[]): Logger {
  return createBoundLogger(printer, [...category], {});
}
