import type { Printer } from "@hacksh/plain-printer";
import {
  filterLogPrinter as filterLogs,
  createFileLogPrinter as createFile,
  type LogLevelInput,
  type LogDestination,
  type FileLogPrinterOptions,
} from "@hacksh/logging";

/** Forward non-log events unchanged. */
export function filterLogPrinter(printer: Printer, minLevel: LogLevelInput): Printer {
  const logs = filterLogs(printer, minLevel);
  if (logs === printer) return printer;
  return { print: (event) => (event.type === "log" ? logs.print(event) : printer.print(event)) };
}

export interface FileLogPrinter extends Printer {
  close(): Promise<void>;
}
export function createFileLogPrinter(
  destination: LogDestination,
  options?: FileLogPrinterOptions,
): FileLogPrinter {
  const logs = createFile(destination, { mode: "async", ...options });
  return {
    print: (event) => (event.type === "log" ? logs.print(event) : undefined),
    close: () => logs.close(),
  };
}
/** Fan out each print event to every target printer in order, keeping synchronous printers synchronous. */
export function combinePrinters(printers: readonly Printer[]): Printer {
  if (printers.length === 1) return printers[0]!;
  return {
    print(event) {
      let pending: Promise<void> | undefined;
      let firstError: unknown;
      let hasError = false;

      const recordError = (error: unknown): void => {
        if (!hasError) {
          firstError = error;
          hasError = true;
        }
      };

      for (const printer of printers) {
        if (pending) {
          pending = pending.then(async () => {
            try {
              await printer.print(event);
            } catch (error) {
              recordError(error);
            }
          });
          continue;
        }
        try {
          const result = printer.print(event);
          if (result) {
            pending = Promise.resolve(result).catch(recordError);
          }
        } catch (error) {
          recordError(error);
        }
      }

      if (pending) {
        return pending.then(() => {
          if (hasError) throw firstError;
        });
      }
      if (hasError) throw firstError;
    },
  };
}
