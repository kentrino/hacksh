import { prepareOutput } from "./terminal-output.ts";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { defineCommand, HackshError, runCommand, runMain } from "./index.ts";
import {
  combinePrinters,
  createFileLogPrinter,
  createPrettyPrinter,
  filterLogPrinter,
  type LogRecord,
  type PrintEvent,
} from "./printer-api.ts";

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "hacksh-log-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("file and directory log destinations", () => {
  it("writes structured JSONL records to a single file while keeping terminal output", async () => {
    const root = await makeTempDir();
    const logPath = join(root, "nested", "app.jsonl");
    const stderr: string[] = [];

    const command = defineCommand({
      name: "deploy",
      run({ logger, output }) {
        output.println("ok");
        logger.step("Deploying {app}", { app: "web" });
        logger.with({ env: "prod" }).success("Deployed {app}", { app: "web" });
      },
    });

    await expect(
      runCommand(command, [], {
        printer: createPrettyPrinter({
          color: false,
          symbols: "ascii",
          stdout: { write: () => undefined },
          stderr: { write: (chunk) => void stderr.push(chunk) },
        }),
        log: { file: logPath },
      }),
    ).resolves.toBe(0);

    expect(stderr.join("")).toContain("Deploying web");
    expect(stderr.join("")).toContain("Deployed web");

    const lines = (await readFile(logPath, "utf8")).trim().split("\n");
    expect(lines).toHaveLength(2);
    const records = lines.map((line) => JSON.parse(line) as LogRecord);
    expect(records[0]).toMatchObject({
      level: "info",
      kind: "step",
      category: ["deploy"],
      message: "Deploying web",
      rawMessage: "Deploying {app}",
      properties: { app: "web" },
    });
    expect(records[1]).toMatchObject({
      level: "info",
      kind: "success",
      category: ["deploy"],
      message: "Deployed web",
      properties: { app: "web", env: "prod" },
    });
  });

  it("preserves stdin issues when writing errors as JSON output and JSONL log properties", async () => {
    const root = await makeTempDir();
    const logPath = join(root, "app.jsonl");
    const stdout: string[] = [];
    const command = defineCommand({
      name: "command",
      run({ logger, output }) {
        const error = new HackshError("Invalid input", {
          kind: "stdin",
          reason: "invalid-value",
          issues: [{ message: "Invalid item", path: ["items", 0, Symbol("key")], code: "custom" }],
        });
        output.json(error);
        logger.error("Could not read stdin", { error });
      },
    });

    await expect(
      runCommand(command, [], {
        env: { NO_COLOR: "1" },
        stdout: { isTTY: false, write: (chunk) => void stdout.push(chunk) },
        stderr: { isTTY: false, write: () => undefined },
        log: { file: logPath },
      }),
    ).resolves.toBe(0);

    const expected = {
      kind: "stdin",
      issues: [{ message: "Invalid item", path: ["items", 0, "Symbol(key)"], code: "custom" }],
    };
    expect(JSON.parse(stdout.join(""))).toMatchObject(expected);
    expect(JSON.parse(await readFile(logPath, "utf8"))).toMatchObject({
      properties: { error: expected },
    });
  });

  it("filters primary output and each file destination independently by level", async () => {
    const root = await makeTempDir();
    const debugFile = join(root, "debug.jsonl");
    const errorFile = join(root, "error.jsonl");
    const primaryEvents: PrintEvent[] = [];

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
      printer: { print: (event) => void primaryEvents.push(event) },
      log: [
        { file: debugFile, level: "debug" },
        { file: errorFile, level: "error" },
      ],
    });

    expect(
      primaryEvents.filter((event) => event.type === "log").map((event) => event.record.level),
    ).toEqual(["warning", "error", "fatal"]);
    expect(primaryEvents.some((event) => event.type === "output")).toBe(true);

    const debugLevels = (await readFile(debugFile, "utf8"))
      .trim()
      .split("\n")
      .map((line) => (JSON.parse(line) as LogRecord).level);
    const errorLevels = (await readFile(errorFile, "utf8"))
      .trim()
      .split("\n")
      .map((line) => (JSON.parse(line) as LogRecord).level);
    expect(debugLevels).toEqual(["debug", "info", "warning", "error", "fatal"]);
    expect(errorLevels).toEqual(["error", "fatal"]);
  });

  it("never suppresses thrown command errors when logLevel is fatal", async () => {
    const stderr: string[] = [];
    vi.spyOn(process, "exit").mockImplementation(((code?: number) => {
      throw new Error(`exit:${code}`);
    }) as never);

    const command = defineCommand({
      name: "command",
      run({ logger }) {
        logger.error("suppressed log");
        throw new HackshError("fatal command failure");
      },
    });

    await expect(
      runMain(command, {
        argv: [],
        logLevel: "fatal",
        env: {},
        stdout: { isTTY: false, write: () => undefined },
        stderr: { isTTY: false, write: (chunk) => void stderr.push(chunk) },
      }),
    ).rejects.toThrow("exit:1");

    const text = stderr.join("");
    expect(text).toContain("fatal command failure");
    expect(text).not.toContain("suppressed log");
    expect(text).not.toContain('{"type":');
  });

  it("treats an empty <PREFIX>_LOG_LEVEL as unset", async () => {
    const levels: string[] = [];
    const command = defineCommand({
      name: "svc",
      run({ logger }) {
        logger.debug("dbg");
        logger.info("inf");
      },
    });
    await runCommand(command, [], {
      env: { SVC_LOG_LEVEL: "" },
      printer: {
        print(event) {
          if (event.type === "log") levels.push(event.record.level);
        },
      },
    });
    expect(levels).toEqual(["info"]);
  });

  it("supports <PREFIX>_LOG_LEVEL, <PREFIX>_LOG_FILE, and <PREFIX>_LOG_DIR environment variables", async () => {
    const root = await makeTempDir();
    const envFile = join(root, "env.jsonl");
    const envDir = join(root, "env-dir");
    const optFile = join(root, "opt.jsonl");
    const primaryLevels: string[] = [];

    const command = defineCommand({
      name: "svc",
      run({ logger }) {
        logger.debug("dbg");
        logger.info("inf");
        logger.error("err");
      },
    });

    await runCommand(command, [], {
      logLevel: "debug",
      log: { file: optFile },
      env: {
        SVC_LOG_LEVEL: "error",
        SVC_LOG_FILE: envFile,
        SVC_LOG_DIR: envDir,
      },
      printer: {
        print(event) {
          if (event.type === "log") primaryLevels.push(event.record.level);
        },
      },
    });

    expect(primaryLevels).toEqual(["error"]);
    expect((await readFile(optFile, "utf8")).trim().split("\n")).toHaveLength(3);
    expect((await readFile(envFile, "utf8")).trim().split("\n")).toHaveLength(3);
    const dirFiles = await readdir(envDir);
    expect(dirFiles).toHaveLength(1);
    expect((await readFile(join(envDir, dirFiles[0]!), "utf8")).trim().split("\n")).toHaveLength(3);
  });

  it("ignores HACKSH_LOG_FILE/DIR and ignores log env vars for unnamed commands", async () => {
    const root = await makeTempDir();
    const ignoredFile = join(root, "ignored.jsonl");
    const ignoredDir = join(root, "ignored-dir");

    await runCommand(
      defineCommand({
        name: "svc",
        run({ logger }) {
          logger.info("hello");
        },
      }),
      [],
      {
        env: { HACKSH_LOG_FILE: ignoredFile, HACKSH_LOG_DIR: ignoredDir },
        printer: { print: () => undefined },
      },
    );
    await runCommand(
      defineCommand({
        name: "command",
        run({ logger }) {
          logger.info("hello");
        },
      }),
      [],
      {
        env: {
          HACKSH_LOG_FILE: ignoredFile,
          HACKSH_LOG_DIR: ignoredDir,
          SVC_LOG_FILE: ignoredFile,
          SVC_LOG_DIR: ignoredDir,
        },
        printer: { print: () => undefined },
      },
    );

    expect(await readdir(root)).toEqual([]);
  });

  it("ignores empty <PREFIX>_LOG_FILE and <PREFIX>_LOG_DIR values", async () => {
    const command = defineCommand({
      name: "svc",
      run({ logger }) {
        logger.info("ok");
      },
    });

    await expect(
      runCommand(command, [], {
        env: { SVC_LOG_FILE: "", SVC_LOG_DIR: "   " },
        printer: { print: () => undefined },
      }),
    ).resolves.toBe(0);
  });

  it.each([
    { label: "neither file nor dir", options: { log: {} as never } },
    { label: "both file and dir", options: { log: { file: "a.log", dir: "logs" } as never } },
    { label: "empty file", options: { log: { file: "   " } } },
    { label: "empty dir", options: { log: { dir: "" } } },
    { label: "invalid format", options: { log: { file: "a.log", format: "xml" as never } } },
    {
      label: "invalid destination level",
      options: { log: { file: "a.log", level: "loud" as never } },
    },
    { label: "invalid append", options: { log: { file: "a.log", append: "yes" as never } } },
    {
      label: "path traversal filename",
      options: { log: { dir: "logs", filename: "../escape.log" } },
    },
    { label: "nested filename", options: { log: { dir: "logs", filename: "sub/file.log" } } },
    { label: "invalid logLevel option", options: { logLevel: "verbose" as never } },
  ])("reports invalid configuration before execution: $label", async ({ options }) => {
    const run = vi.fn();
    const onError = vi.fn();
    const exit = vi.spyOn(process, "exit").mockImplementation(((code?: number) => {
      throw new Error(`exit:${code}`);
    }) as never);
    const events: PrintEvent[] = [];

    await expect(
      runMain(defineCommand({ name: "svc", run }), {
        argv: [],
        env: {},
        ...options,
        onError,
        printer: { print: (event) => void events.push(event) },
      }),
    ).rejects.toThrow("exit:1");

    expect(events).toEqual([
      {
        type: "error",
        error: { kind: "unexpected", name: "TypeError", message: expect.any(String) },
      },
    ]);
    expect(run).not.toHaveBeenCalled();
    expect(onError).not.toHaveBeenCalled();
    expect(exit).toHaveBeenCalledExactlyOnceWith(1);
  });

  it("rejects the invocation when a log file destination cannot be opened", async () => {
    const root = await makeTempDir();
    const command = defineCommand({
      name: "command",
      run({ logger }) {
        logger.info("cannot write to directory path");
      },
    });

    await expect(
      runCommand(command, [], {
        env: {},
        printer: { print: () => undefined },
        log: { file: root },
      }),
    ).rejects.toMatchObject({ code: "EISDIR" });
  });

  it("exposes composable printer helpers from hacksh/printer", async () => {
    const root = await makeTempDir();
    const filePath = join(root, "composed.jsonl");
    const seen: string[] = [];

    const filePrinter = createFileLogPrinter({ file: filePath, level: "info" });
    const combined = combinePrinters([
      filterLogPrinter(
        {
          print(event) {
            if (event.type === "log") seen.push(event.record.message);
          },
        },
        "warning",
      ),
      filePrinter,
    ]);

    try {
      await combined.print({
        type: "log",
        record: {
          level: "info",
          kind: "message",
          category: ["demo"],
          message: "info message",
          rawMessage: "info message",
          properties: {},
          timestamp: 1_797_000_000_000,
        },
      });
      await combined.print({
        type: "log",
        record: {
          level: "warning",
          kind: "message",
          category: ["demo"],
          message: "warn message",
          rawMessage: "warn message",
          properties: {},
          timestamp: 1_797_000_000_001,
        },
      });
    } finally {
      await filePrinter.close();
    }

    expect(seen).toEqual(["warn message"]);
    const written = (await readFile(filePath, "utf8"))
      .trim()
      .split("\n")
      .map((line) => (JSON.parse(line) as LogRecord).message);
    expect(written).toEqual(["info message", "warn message"]);
  });
});

it("validates each configured option before reading its environment override", () => {
  const root = defineCommand({ name: "svc", run() {} });
  const level = vi.fn(() => "warn");
  const file = vi.fn(() => "events.jsonl");
  const env = {
    get SVC_LOG_LEVEL() {
      return level();
    },
    get SVC_LOG_FILE() {
      return file();
    },
  };
  expect(() => prepareOutput(root, { logLevel: "invalid" as never }, env)).toThrow("logLevel");
  expect(level).not.toHaveBeenCalled();
  expect(() => prepareOutput(root, { log: { file: "" } }, env)).toThrow("log.file");
  expect(level).toHaveBeenCalledOnce();
  expect(file).not.toHaveBeenCalled();
});
