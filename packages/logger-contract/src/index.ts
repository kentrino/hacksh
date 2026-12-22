export type LogLevel = "trace" | "debug" | "info" | "warning" | "error" | "fatal";

export type LogKind = "message" | "step" | "success";

export type LogProperties = Record<string, unknown>;

/** A structured message emitted by a logger. */
export interface LogRecord {
  /** Ordered ancestors, also available when a level filter removed their start records. */
  scope?: readonly { id: string; name: string }[];
  branch?:
    | { type: "group" | "step-start"; id: string }
    | { type: "step-end"; id: string; success: boolean; durationMs: number; skipped?: boolean };
  level: LogLevel;
  kind: LogKind;
  category: readonly string[];
  message: string;
  rawMessage: string;
  properties: LogProperties;
  timestamp: number;
}

export interface LogPrintEvent {
  type: "log";
  record: LogRecord;
}

export interface LogPrinter {
  /** Complete a batch after its last print, before any subsequent writes. */
  flush?(): void | Promise<void>;
  print(event: LogPrintEvent): void | Promise<void>;
}
