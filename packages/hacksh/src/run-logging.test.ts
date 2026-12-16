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
import { filterLogPrinter, type LogRecord, type PrintEvent } from "./printer-api.ts";

afterEach(() => vi.restoreAllMocks());

describe("run logger", () => {
  it("uses subCommands keys rather than subcommand names in the category", async () => {
    const categories: (readonly string[])[] = [];
    const root = defineCommand({
      name: "app",
      subCommands: {
        deploy: defineCommand({
          name: "ship",
          run({ logger }) {
            expectTypeOf(logger).toEqualTypeOf<Logger>();
            categories.push(logger.category);
          },
        }),
      },
    });

    await runCommand(root, ["deploy"], { printer: { print() {} } });

    expect(categories).toEqual([["app", "deploy"]]);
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

  it("normalizes warn to warning identically across typed options and env, keeping emitted levels canonical", async () => {
    const command = defineCommand({
      name: "my-cli",
      run({ logger }) {
        logger.info("info");
        logger.step("step");
        logger.success("success");
        logger.warn("warn");
        logger.error("error");
      },
    });

    async function collect(options: {
      logLevel?: "warn" | "warning";
      env?: Record<string, string>;
    }) {
      const records: LogRecord[] = [];
      await runCommand(command, [], {
        ...options,
        printer: {
          print(event) {
            if (event.type === "log") records.push(event.record);
          },
        },
      });
      return records.map(({ level, kind, message }) => ({ level, kind, message }));
    }

    const expected = [
      { level: "warning", kind: "message", message: "warn" },
      { level: "error", kind: "message", message: "error" },
    ];

    expect(await collect({ logLevel: "warn", env: {} })).toEqual(expected);
    expect(await collect({ logLevel: "warning", env: {} })).toEqual(expected);
    expect(await collect({ env: { MY_CLI_LOG_LEVEL: "warn" } })).toEqual(expected);
    expect(await collect({ env: { MY_CLI_LOG_LEVEL: "warning" } })).toEqual(expected);
  });

  it("shows step and success at info and suppresses them at warning", async () => {
    const command = defineCommand({
      name: "my-cli",
      run({ logger }) {
        logger.debug("debug");
        logger.step("step");
        logger.success("success");
        logger.warn("warn");
      },
    });

    async function collect(logLevel: "info" | "warning" | "warn") {
      const records: LogRecord[] = [];
      await runCommand(command, [], {
        logLevel,
        env: {},
        printer: {
          print(event) {
            if (event.type === "log") records.push(event.record);
          },
        },
      });
      return records.map(({ level, kind, message }) => ({ level, kind, message }));
    }

    expect(await collect("info")).toEqual([
      { level: "info", kind: "step", message: "step" },
      { level: "info", kind: "success", message: "success" },
      { level: "warning", kind: "message", message: "warn" },
    ]);
    expect(await collect("warning")).toEqual([
      { level: "warning", kind: "message", message: "warn" },
    ]);
    expect(await collect("warn")).toEqual([{ level: "warning", kind: "message", message: "warn" }]);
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
