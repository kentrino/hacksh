import type { ExecPrintEvent, ExecOutputPrintEvent } from "./printer.ts";

// Keep correlation out of public events and serialized logs. Only object
// identity is used, including when the command itself is hidden.
const groups = new WeakMap<ExecPrintEvent | ExecOutputPrintEvent, object>();
const terminalEvents = new WeakSet<ExecPrintEvent | ExecOutputPrintEvent>();

export function isTerminalExecEvent(event: ExecPrintEvent | ExecOutputPrintEvent) {
  return terminalEvents.has(event);
}

export function groupExecEvent<T extends ExecPrintEvent | ExecOutputPrintEvent>(
  event: T,
  group: object,
  terminal = false,
): T {
  if (terminal) terminalEvents.add(event);
  groups.set(event, group);
  return event;
}
export function execGroup(event: ExecPrintEvent | ExecOutputPrintEvent) {
  return groups.get(event);
}
