// While a prompt owns the terminal, the live view stays suspended.
import { createInteractivePrinter } from "./interactive.ts";
import { printLog } from "./fixture-log.ts";

const printer = createInteractivePrinter(
  { owner: "prompt", startMouseObservation: () => () => undefined },
  new AbortController().signal,
  false,
  false,
);
await printLog(printer, "info", "Settings", { scene: { name: "Moon", palette: "Jade" } });
const prompt = { kind: "confirm", message: "Ready?", value: true } as const;
await printer.print({
  type: "prompt",
  prompt: { ...prompt, status: "active", defaultValue: true },
});
process.stdin.setRawMode(true);
await new Promise<void>((resolve) => process.stdin.once("data", () => resolve()));
process.stdin.pause();
process.stdin.setRawMode(false);
await printer.print({ type: "prompt", prompt: { ...prompt, status: "submitted" } });
await printer.finish(true);
