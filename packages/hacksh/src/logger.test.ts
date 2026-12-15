import { afterEach, describe, expect, expectTypeOf, it, vi } from "vite-plus/test";
import { z } from "zod";
import { getUsageCommand } from "./errors.ts";
import {
  defineCommand,
  HackshError,
  parseArgs,
  runCommand,
  runMain,
  type Logger,
} from "./index.ts";
import {
  filterLogPrinter,
  formatLogRecordJsonl,
  type LogRecord,
  type PrintEvent,
} from "./printer-api.ts";

afterEach(() => vi.restoreAllMocks());

describe("run logger", () => {
  it("emits every level and info kind as structured, interpolated records", async () => {
    vi.spyOn(Date, "now").mockReturnValue(1_797_000_000_000);
    const records: LogRecord[] = [];
    const command = defineCommand({
      name: "tool",
      run({ logger }) {
        expectTypeOf(logger).toEqualTypeOf<Logger>();
        logger.trace("trace {value}", { value: 1 });
        logger.debug("debug", { value: 2 });
        logger.info("info", { value: 3 });
        logger.warn("warn", { value: 4 });
        logger.error("error", { value: 5 });
        logger.fatal("fatal", { value: 6 });
        logger.step("step", { value: 7 });
        logger.success("success", { value: 8 });
      },
    });

    await runCommand(command, [], {
      logLevel: "trace",
      printer: {
        print(event) {
          if (event.type === "log") records.push(event.record);
        },
      },
    });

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

  it("uses subCommands keys rather than subcommand names in the category", async () => {
    const categories: (readonly string[])[] = [];
    const root = defineCommand({
      name: "app",
      subCommands: {
        deploy: defineCommand({
          name: "ship",
          run({ logger }) {
            categories.push(logger.category);
          },
        }),
      },
    });

    await runCommand(root, ["deploy"], { printer: { print() {} } });

    expect(categories).toEqual([["app", "deploy"]]);
  });

  it("merges bound properties with call precedence and composes child categories", async () => {
    const records: LogRecord[] = [];
    const leaf = defineCommand({
      run({ logger }) {
        expect(logger.category).toEqual(["root", "group", "leaf"]);
        logger
          .with({ app: "bound", env: "prod", attempt: 1 })
          .with({ attempt: 2 })
          .getChild("upload")
          .info("Deploying {app} to {env}, attempt {attempt}: {missing}", {
            app: "explicit",
            attempt: 3,
          });
        return;
      },
    });
    const root = defineCommand({
      name: "root",
      subCommands: { group: defineCommand({ subCommands: { leaf } }) },
    });

    await runCommand(root, ["group", "leaf"], {
      printer: {
        print(event) {
          if (event.type === "log") records.push(event.record);
        },
      },
    });

    expect(records[0]).toMatchObject({
      category: ["root", "group", "leaf", "upload"],
      message: "Deploying explicit to prod, attempt 3: {missing}",
      rawMessage: "Deploying {app} to {env}, attempt {attempt}: {missing}",
      properties: { app: "explicit", env: "prod", attempt: 3 },
    });
  });

  it("keeps records when placeholder values cannot be converted", async () => {
    const records: LogRecord[] = [];
    const nullPrototypeValue = Object.create(null) as object;
    const nullPrototypeProperties = Object.assign(Object.create(null), {
      value: nullPrototypeValue,
    }) as Record<string, unknown>;
    const throwingValue = {
      toString(): string {
        throw new Error("cannot format");
      },
    };
    const command = defineCommand({
      name: "command",
      run({ logger }) {
        logger.info("Null prototype: {value}", nullPrototypeProperties);
        logger.info("Throwing conversion: {value}", { value: throwingValue });
      },
    });

    await runCommand(command, [], {
      printer: {
        print(event) {
          if (event.type === "log") records.push(event.record);
        },
      },
    });

    expect(records).toHaveLength(2);
    expect(records.map(({ message }) => message)).toEqual([
      "Null prototype: {value}",
      "Throwing conversion: {value}",
    ]);
    expect(records[0]?.properties.value).toBe(nullPrototypeValue);
    expect(records[1]?.properties.value).toBe(throwingValue);
  });

  it("retains Error inputs as canonical structured properties", async () => {
    const records: LogRecord[] = [];
    const failure = new Error("connection lost", { cause: new Error("socket closed") });
    const command = defineCommand({
      name: "command",
      run({ logger }) {
        logger.with({ requestId: "req-1" }).error(failure, { retryable: true });
        return;
      },
    });

    await runCommand(command, [], {
      printer: {
        print(event) {
          if (event.type === "log") records.push(event.record);
        },
      },
    });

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

  it("canonically summarizes actual validation errors in log properties and nested causes", async () => {
    const invalid = defineCommand({
      name: "invalid",
      args: z.object({ count: z.number() }),
    });
    const validation = await parseArgs(invalid, ["--count", "nope"]).then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(validation).toBeInstanceOf(HackshError);
    expect((validation as HackshError).detail.kind).toBe("validation");
    const outer = new Error("outer", { cause: validation });
    (validation as HackshError & { related: Error }).related = outer;

    const events: PrintEvent[] = [];
    await runCommand(
      defineCommand({
        name: "command",
        run({ logger }) {
          logger.info("validation", { validation });
          return;
        },
      }),
      [],
      { printer: { print: (event) => void events.push(event) } },
    );

    const log = events[0];
    expect(log).toMatchObject({
      type: "log",
      record: {
        properties: {
          validation: {
            kind: "validation",
            name: "HackshError",
            issues: [{ arg: "--count", reason: "invalid-value" }],
          },
        },
      },
    });
    if (log?.type !== "log") throw new Error("Expected a log event");
    const summary = log.record.properties.validation as {
      properties: { related: { cause: unknown } };
    };
    expect(summary).not.toHaveProperty("command");
    expect(summary.properties.related.cause).toBe(summary);
    expect(summary).not.toHaveProperty("issues.0.zod");
  });

  it("preserves class serialization and Buffer identity before JSON normalization", async () => {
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
    const events: PrintEvent[] = [];
    await runCommand(
      defineCommand({
        name: "command",
        run({ logger }) {
          logger.info("payment", { money, buffer });
          return;
        },
      }),
      [],
      { printer: { print: (event) => void events.push(event) } },
    );

    const log = events[0];
    if (log?.type !== "log") throw new Error("Expected a log event");
    expect(log.record.properties.money).toBe(money);
    expect(log.record.properties.buffer).toBe(buffer);

    expect(JSON.parse(formatLogRecordJsonl(log.record))).toMatchObject({
      properties: {
        money: "$2.50",
        buffer: { type: "Buffer", data: [1, 2, 3] },
      },
    });
  });

  it("serializes log writes and drains them before completing the invocation", async () => {
    const sequence: string[] = [];
    let releaseFirst: (() => void) | undefined;
    const invocation = runCommand(
      defineCommand({
        name: "command",
        run({ logger }) {
          logger.info("first");
          logger.info("second");
        },
      }),
      [],
      {
        printer: {
          async print(event) {
            if (event.type !== "log") return;
            sequence.push(`start:${event.record.message}`);
            if (event.record.message === "first") {
              await new Promise<void>((resolve) => {
                releaseFirst = resolve;
              });
            }
            sequence.push(`end:${event.record.message}`);
          },
        },
      },
    );

    await vi.waitFor(() => expect(releaseFirst).toBeTypeOf("function"));
    expect(sequence).toEqual(["start:first"]);
    releaseFirst?.();
    await invocation;
    expect(sequence).toEqual(["start:first", "end:first", "start:second", "end:second"]);
  });

  it("rejects after run when an asynchronous log write fails", async () => {
    const failure = new Error("log failed");
    const command = defineCommand({
      name: "command",
      run({ logger }) {
        logger.info("queued");
      },
    });

    await expect(
      runCommand(command, [], {
        printer: {
          print: async (event) =>
            event.type === "log" ? Promise.reject(failure) : Promise.resolve(),
        },
      }),
    ).rejects.toBe(failure);
  });

  it("filters log records by logLevel while preserving non-log events", async () => {
    const events: PrintEvent[] = [];
    const command = defineCommand({
      name: "app",
      run({ logger, output }) {
        output.println("result");
        logger.trace("t");
        logger.debug("d");
        logger.info("i");
        logger.warn("w");
        logger.error("e");
        logger.fatal("f");
      },
    });

    await runCommand(command, [], {
      env: {},
      logLevel: "warning",
      printer: { print: (event) => void events.push(event) },
    });

    expect(
      events.filter((event) => event.type === "log").map((event) => event.record.level),
    ).toEqual(["warning", "error", "fatal"]);
    expect(events.some((event) => event.type === "output")).toBe(true);
  });

  it("lets <PREFIX>_LOG_LEVEL override logLevel and never suppresses thrown command errors", async () => {
    const stderr: string[] = [];
    vi.spyOn(process, "exit").mockImplementation(((code?: number) => {
      throw new Error(`exit:${code}`);
    }) as never);

    const command = defineCommand({
      name: "my-cli",
      run({ logger }) {
        logger.error("suppressed");
        throw new HackshError("command failed");
      },
    });

    await expect(
      runMain(command, {
        argv: [],
        logLevel: "debug",
        env: { MY_CLI_LOG_LEVEL: "fatal" },
        stdout: { isTTY: false, write: () => undefined },
        stderr: { isTTY: false, write: (chunk) => void stderr.push(chunk) },
      }),
    ).rejects.toThrow("exit:1");

    const text = stderr.join("");
    expect(text).toContain("command failed");
    expect(text).not.toContain("suppressed");
    expect(text).not.toContain('{"type":');
  });

  it("ignores HACKSH_LOG_LEVEL and ignores log level env vars for unnamed commands", async () => {
    const levels: string[] = [];
    await runCommand(
      defineCommand({
        name: "my-cli",
        run({ logger }) {
          logger.info("visible");
        },
      }),
      [],
      {
        env: { HACKSH_LOG_LEVEL: "fatal" },
        printer: {
          print(event) {
            if (event.type === "log") levels.push(event.record.level);
          },
        },
      },
    );
    await runCommand(
      defineCommand({
        name: "command",
        run({ logger }) {
          logger.info("visible");
        },
      }),
      [],
      {
        env: { HACKSH_LOG_LEVEL: "fatal", MY_CLI_LOG_LEVEL: "fatal" },
        printer: {
          print(event) {
            if (event.type === "log") levels.push(event.record.level);
          },
        },
      },
    );
    expect(levels).toEqual(["info", "info"]);
  });

  it("uses warn as a warning threshold that overrides the logLevel option", async () => {
    const records: LogRecord[] = [];
    const command = defineCommand({
      name: "my-cli",
      run({ logger }) {
        logger.info("hidden");
        logger.warn("visible");
        logger.error("also visible");
      },
    });

    await runCommand(command, [], {
      logLevel: "error",
      env: { MY_CLI_LOG_LEVEL: "warn" },
      printer: {
        print(event) {
          if (event.type === "log") records.push(event.record);
        },
      },
    });

    expect(records.map(({ level }) => level)).toEqual(["warning", "error"]);
  });

  it.each([
    { logLevel: undefined, expected: ["info", "warn"] },
    { logLevel: "warning" as const, expected: ["warn"] },
  ])(
    "ignores an empty runtime log level with logLevel=$logLevel",
    async ({ logLevel, expected }) => {
      const messages: string[] = [];
      const command = defineCommand({
        name: "my-cli",
        run({ logger }) {
          logger.trace("trace");
          logger.info("info");
          logger.warn("warn");
        },
      });

      await runCommand(command, [], {
        logLevel,
        env: { MY_CLI_LOG_LEVEL: "" },
        printer: {
          print(event) {
            if (event.type === "log") messages.push(event.record.message);
          },
        },
      });

      expect(messages).toEqual(expected);
    },
  );

  it.each(["verbose", "WARN", " "])("rejects a runtime log level of %j", async (value) => {
    const run = vi.fn();
    const onError = vi.fn();
    const command = defineCommand({ name: "my-cli", run });

    await expect(
      runCommand(command, [], { env: { MY_CLI_LOG_LEVEL: value }, onError }),
    ).resolves.toBe(2);
    expect(onError).toHaveBeenCalledExactlyOnceWith(expect.any(HackshError));
    const reportedError = onError.mock.calls[0]?.[0] as HackshError;
    expect(getUsageCommand(reportedError)).toBe(command);
    expect(reportedError).toMatchObject({
      detail: { kind: "usage", reason: "invalid-environment" },
      message: `Invalid MY_CLI_LOG_LEVEL value ${JSON.stringify(value)}; expected trace, debug, info, warning, error, fatal (or warn)`,
    });
    expect(run).not.toHaveBeenCalled();
  });

  it("reports an invalid runtime log level through the runCommand printer", async () => {
    const run = vi.fn();
    const events: PrintEvent[] = [];
    const printer = { print: (event: PrintEvent) => void events.push(event) };
    const command = defineCommand({ name: "my-cli", run });

    await expect(
      runCommand(command, [], { env: { MY_CLI_LOG_LEVEL: "verbose" }, printer }),
    ).resolves.toBe(2);
    expect(events).toEqual([
      {
        type: "error",
        error: expect.objectContaining({ kind: "usage", reason: "invalid-environment" }),
      },
    ]);
    expect(run).not.toHaveBeenCalled();
  });

  it.each([false, true])(
    "reports an invalid runtime log level with onError=%s",
    async (withHook) => {
      const run = vi.fn();
      const onError = vi.fn();
      const exit = vi.spyOn(process, "exit").mockImplementation((() => undefined) as never);
      const stderr: string[] = [];
      const stdout = vi.fn();
      const command = defineCommand({ name: "my-cli", run });

      await runMain(command, {
        argv: [],
        env: { MY_CLI_LOG_LEVEL: "verbose" },
        stdout: { isTTY: false, write: stdout },
        stderr: { isTTY: false, write: (chunk) => void stderr.push(chunk) },
        ...(withHook ? { onError } : {}),
      });

      expect(exit).toHaveBeenCalledExactlyOnceWith(2);
      expect(stdout).not.toHaveBeenCalled();
      if (withHook) {
        expect(onError).toHaveBeenCalledExactlyOnceWith(expect.any(HackshError));
        expect(onError.mock.calls[0]?.[0]).toMatchObject({
          detail: { kind: "usage", reason: "invalid-environment" },
        });
        expect(stderr).toEqual([]);
      } else {
        expect(stderr.join("")).toContain('Invalid MY_CLI_LOG_LEVEL value "verbose"');
        expect(stderr.join("")).not.toContain("USAGE");
      }
      expect(run).not.toHaveBeenCalled();
    },
  );

  it("reports an invalid programmatic logLevel before execution and exits with 1", async () => {
    const run = vi.fn();
    const onError = vi.fn();
    const exit = vi.spyOn(process, "exit").mockImplementation(((code?: number) => {
      throw new Error(`exit:${code}`);
    }) as never);
    const events: PrintEvent[] = [];

    await expect(
      runMain(defineCommand({ name: "my-cli", run }), {
        argv: [],
        logLevel: "verbose" as never,
        env: { MY_CLI_LOG_LEVEL: "warning" },
        onError,
        printer: { print: (event) => void events.push(event) },
      }),
    ).rejects.toThrow("exit:1");

    expect(events).toEqual([
      {
        type: "error",
        error: {
          kind: "unexpected",
          name: "TypeError",
          message:
            "Invalid logLevel value verbose; expected trace, debug, info, warning, error, fatal (or warn)",
        },
      },
    ]);
    expect(run).not.toHaveBeenCalled();
    expect(onError).not.toHaveBeenCalled();
    expect(exit).toHaveBeenCalledExactlyOnceWith(1);
  });

  it("filters debug and trace records from the primary output by default", async () => {
    const levels: string[] = [];
    await runCommand(
      defineCommand({
        name: "my-cli",
        run({ logger }) {
          logger.trace("trace");
          logger.debug("debug");
          logger.info("info");
        },
      }),
      [],
      {
        printer: {
          print(event) {
            if (event.type === "log") levels.push(event.record.level);
          },
        },
      },
    );
    expect(levels).toEqual(["info"]);
  });

  it("exposes filterLogPrinter from hacksh/printer", async () => {
    const seen: string[] = [];
    const printer = filterLogPrinter(
      {
        print(event) {
          if (event.type === "log") seen.push(event.record.message);
        },
      },
      "error",
    );

    await printer.print({
      type: "log",
      record: {
        level: "info",
        kind: "message",
        category: [],
        message: "hidden",
        rawMessage: "hidden",
        properties: {},
        timestamp: 1,
      },
    });
    await printer.print({
      type: "log",
      record: {
        level: "error",
        kind: "message",
        category: [],
        message: "visible",
        rawMessage: "visible",
        properties: {},
        timestamp: 2,
      },
    });

    expect(seen).toEqual(["visible"]);
  });
});
