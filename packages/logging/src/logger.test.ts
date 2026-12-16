import { afterEach, expect, it, vi } from "vite-plus/test";
import type { LogRecord } from "@hacksh/printer";
import { createLogger, filterLogPrinter, formatLogRecordJsonl } from "./index.ts";

afterEach(() => vi.restoreAllMocks());

function captureLogger(category = ["command"]) {
  const records: LogRecord[] = [];
  const logger = createLogger(
    {
      print(event) {
        if (event.type === "log") records.push(event.record);
      },
    },
    category,
  );
  return { logger, records };
}

it("emits every level and info kind as structured, interpolated records", () => {
  vi.spyOn(Date, "now").mockReturnValue(1_797_000_000_000);
  const { logger, records } = captureLogger(["tool"]);
  logger.trace("trace {value}", { value: 1 });
  logger.debug("debug", { value: 2 });
  logger.info("info", { value: 3 });
  logger.warn("warn", { value: 4 });
  logger.error("error", { value: 5 });
  logger.fatal("fatal", { value: 6 });
  logger.step("step", { value: 7 });
  logger.success("success", { value: 8 });

  expect(records.map(({ level, kind }) => [level, kind])).toEqual([
    ["trace", "message"],
    ["debug", "message"],
    ["info", "message"],
    ["warning", "message"],
    ["error", "message"],
    ["fatal", "message"],
    ["info", "step"],
    ["info", "success"],
  ]);
  expect(records[0]).toEqual({
    level: "trace",
    kind: "message",
    category: ["tool"],
    message: "trace 1",
    rawMessage: "trace {value}",
    properties: { value: 1 },
    timestamp: 1_797_000_000_000,
  });
});

it("merges bound properties with call precedence and composes child categories", () => {
  const { logger, records } = captureLogger(["root", "group", "leaf"]);
  expect(logger.category).toEqual(["root", "group", "leaf"]);
  logger
    .with({ app: "bound", env: "prod", attempt: 1 })
    .with({ attempt: 2 })
    .getChild("upload")
    .info("Deploying {app} to {env}, attempt {attempt}: {missing}", {
      app: "explicit",
      attempt: 3,
    });
  expect(records[0]).toMatchObject({
    category: ["root", "group", "leaf", "upload"],
    message: "Deploying explicit to prod, attempt 3: {missing}",
    rawMessage: "Deploying {app} to {env}, attempt {attempt}: {missing}",
    properties: { app: "explicit", env: "prod", attempt: 3 },
  });
});

it("keeps records when placeholder values cannot be converted", () => {
  const { logger, records } = captureLogger();
  const nullPrototypeValue = Object.create(null) as object;
  const nullPrototypeProperties = Object.assign(Object.create(null), {
    value: nullPrototypeValue,
  }) as Record<string, unknown>;
  const throwingValue = {
    toString(): string {
      throw new Error("cannot format");
    },
  };
  logger.info("Null prototype: {value}", nullPrototypeProperties);
  logger.info("Throwing conversion: {value}", { value: throwingValue });
  expect(records).toHaveLength(2);
  expect(records.map(({ message }) => message)).toEqual([
    "Null prototype: {value}",
    "Throwing conversion: {value}",
  ]);
  expect(records[0]?.properties.value).toBe(nullPrototypeValue);
  expect(records[1]?.properties.value).toBe(throwingValue);
});

it("retains Error inputs as canonical structured properties", () => {
  const { logger, records } = captureLogger();
  const failure = new Error("connection lost", { cause: new Error("socket closed") });
  logger.with({ requestId: "req-1" }).error(failure, { retryable: true });
  expect(records[0]).toMatchObject({
    level: "error",
    message: "connection lost",
    rawMessage: "connection lost",
    properties: {
      requestId: "req-1",
      retryable: true,
      error: {
        kind: "error",
        name: "Error",
        message: "connection lost",
        cause: { kind: "error", name: "Error", message: "socket closed" },
      },
    },
  });
  expect(records[0]?.properties.error).not.toBe(failure);
});

it("preserves class serialization and Buffer identity before JSON normalization", () => {
  class Money {
    constructor(
      readonly cents: number,
      readonly error: Error,
    ) {}

    toJSON(): string {
      return `$${(this.cents / 100).toFixed(2)}`;
    }
  }

  const money = new Money(250, new Error("not part of the display value"));
  const buffer = Buffer.from([1, 2, 3]);
  const { logger, records } = captureLogger();
  logger.info("payment", { money, buffer });
  const record = records[0]!;
  expect(record.properties.money).toBe(money);
  expect(record.properties.buffer).toBe(buffer);

  expect(JSON.parse(formatLogRecordJsonl(record))).toMatchObject({
    properties: {
      money: "$2.50",
      buffer: { type: "Buffer", data: [1, 2, 3] },
    },
  });
});

it("filters step and success at info and normalizes warn in filterLogPrinter", () => {
  const collect = (minLevel: "info" | "warning" | "warn") => {
    const records: LogRecord[] = [];
    const logger = createLogger(
      filterLogPrinter(
        {
          print(event) {
            if (event.type === "log") records.push(event.record);
          },
        },
        minLevel,
      ),
      ["tool"],
    );
    logger.debug("debug");
    logger.step("step");
    logger.success("success");
    logger.warn("warn");
    return records.map(({ level, kind }) => [level, kind]);
  };

  expect(collect("info")).toEqual([
    ["info", "step"],
    ["info", "success"],
    ["warning", "message"],
  ]);
  expect(collect("warning")).toEqual([["warning", "message"]]);
  expect(collect("warn")).toEqual([["warning", "message"]]);
});
