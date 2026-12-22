/** Standalone Node.js logging without a command invocation. */
export {
  createLogger,
  createFileLogPrinter,
  filterLogPrinter,
  formatLogRecordJsonl,
  formatLogRecordText,
  LOG_LEVELS,
  isLogLevel,
  parseLogLevel,
  type StandaloneLogger,
  type Logger,
  type LogPrinter,
  type LogRecord,
  type LogProperties,
  type LogKind,
  type LogPrintEvent,
  type LogLevel,
  type LogLevelInput,
  type LogDestination,
  type LogFileDestination,
  type LogDirDestination,
  type LogFileFormat,
  type LogRunInfo,
  type FileLogPrinter,
  type FileLogPrinterOptions,
} from "@hacksh/logging";

import { createLogger, type LogPrinter } from "@hacksh/logging";
import {
  createPlainPrinter,
  resolveTerminalMode,
  type PlainPrinterOptions,
} from "@hacksh/plain-printer";
import type { InteractivePrinter } from "@hacksh/pretty-printer";

export function logger({
  printer,
  category,
}: {
  printer: LogPrinter;
  category?: readonly string[];
}) {
  return createLogger(printer, category);
}

export function createPlainLogPrinter(options: PlainPrinterOptions = {}): LogPrinter {
  return createPlainPrinter(options);
}

/** Use a live tree on a terminal and linear output when redirected. */
export function createPrettyLogPrinter({ color }: { color?: boolean } = {}): LogPrinter {
  const mode = resolveTerminalMode();
  if (!mode.interactive) return createPlainLogPrinter({ color });
  let live: Promise<InteractivePrinter> | undefined;
  return {
    async print(event) {
      live ??= import("@hacksh/pretty-printer").then(({ createStandalonePrinter }) =>
        createStandalonePrinter(color ?? mode.color.stderr),
      );
      const printer = await live;
      await printer.print(event);
    },
    async flush() {
      const current = live;
      live = undefined;
      const printer = await current;
      await printer?.finish(true);
    },
  };
}
