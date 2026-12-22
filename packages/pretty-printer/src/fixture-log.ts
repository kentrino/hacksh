import type { Printer, LogLevel, LogProperties } from "@hacksh/plain-printer";

export function printLog(
  printer: Printer,
  level: LogLevel,
  message: string,
  properties: LogProperties = {},
) {
  return printer.print({
    type: "log",
    record: {
      level,
      kind: "message",
      category: [],
      message,
      rawMessage: message,
      properties,
      timestamp: 0,
    },
  });
}
