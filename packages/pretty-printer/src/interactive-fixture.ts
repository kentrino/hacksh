// Drive the live printer in a PTY without a command runner.
import { createInteractivePrinter } from "./interactive.ts";
import { printLog } from "./fixture-log.ts";

const state = process.argv[2];
const printer = createInteractivePrinter(
  { owner: undefined, startMouseObservation: () => () => undefined },
  new AbortController().signal,
  false,
  state !== "failure",
);

await printLog(printer, "debug", "debug log");
await printLog(printer, "info", "ready log");
await printer.print({ type: "output", kind: "text", text: "first result\n" });
const payload = { value: 42 };
await printer.print({ type: "output", kind: "json", data: payload });
payload.value = 0;
if (state === "exit") process.exit(0);
// The PTY sends a key after observing the live log.
await new Promise<void>((resolve) => process.stdin.once("data", () => resolve()));
if (state === "raw")
  await printer.print({ type: "raw", stream: "stderr", text: "exact diagnostic\n" });
await printer.finish(state !== "failure");
if (process.stdin.isRaw) throw new Error("stdin left raw");
