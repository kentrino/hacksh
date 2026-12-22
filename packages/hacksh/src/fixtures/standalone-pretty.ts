import { logger, createPrettyLogPrinter } from "../logging.ts";
const log = logger({ printer: createPrettyLogPrinter({ color: false }) });
log.group("API").info("connected");
await new Promise<void>((resolve) => {
  function done(chunk: Buffer) {
    if (!chunk.toString().includes("n")) return;
    process.stdin.off("data", done);
    resolve();
  }
  process.stdin.on("data", done);
  // Let the printer own resuming stdin for the duration of the live view.
  process.stdin.pause();
});
await log.flush();
if (process.stdin.isRaw) throw new Error("stdin left raw");
log.success("done");
await log.flush();
