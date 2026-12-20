import type { ExecPrintEvent, ExecOutputPrintEvent } from "./printer.ts";

// Keep correlation out of public events and serialized logs. Only object
// identity is used, including when the command itself is hidden.
const groups = new WeakMap<ExecPrintEvent | ExecOutputPrintEvent, object>();
export function groupExecEvent<T extends ExecPrintEvent | ExecOutputPrintEvent>(
  event: T,
  group: object,
): T {
  groups.set(event, group);
  return event;
}
export function execGroup(event: ExecPrintEvent | ExecOutputPrintEvent) {
  return groups.get(event);
}
