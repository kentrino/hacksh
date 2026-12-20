// Drive the live printer in a PTY without a command runner.
import { createInteractivePrinter } from "./interactive.ts";
import type { LogLevel } from "@hacksh/plain-printer";

const state = process.argv[2];
const printer = createInteractivePrinter(
  { owner: undefined, startMouseObservation: () => () => undefined },
  new AbortController().signal,
  false,
  state !== "failure",
);

function log(level: LogLevel, message: string) {
  return printer.print({
    type: "log",
    record: {
      level,
      kind: "message",
      category: [],
      message,
      rawMessage: message,
      properties: {},
      timestamp: 0,
    },
  });
}

await log("debug", "debug log");
await log("info", "ready log");
await printer.print({ type: "output", kind: "text", text: "first result\n" });
const payload = { value: 42 };
await printer.print({ type: "output", kind: "json", data: payload });
payload.value = 0;
if (state === "exit") process.exit(0);
// Let the live view draw before it is removed.
await new Promise((resolve) => setTimeout(resolve, 100));
await printer.finish(state !== "failure");
if (process.stdin.isRaw) throw new Error("stdin left raw");
