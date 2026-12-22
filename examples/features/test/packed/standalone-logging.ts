import {
  logger,
  createPlainLogPrinter,
  createPrettyLogPrinter,
  createLogger,
  type LogPrinter,
  type LogRecord,
} from "hacksh/logging";
for (const printer of [
  createPlainLogPrinter({ color: false }),
  createPrettyLogPrinter({ color: false }),
]) {
  const standalone = logger({ printer });
  standalone.info("standalone");
  await standalone.flush();
}
const records: LogRecord[] = [];
const printer: LogPrinter = {
  print({ record }) {
    records.push(record);
  },
};
const log = createLogger(printer);
const result: number = await log.step("compute", async () => 42);
log.info("Done", { result });
await log.flush();
