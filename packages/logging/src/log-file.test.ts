import { spawnSync } from "node:child_process";
import { mkdtemp, readdir, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vite-plus/test";
import type { LogPrintEvent as PrintEvent, LogRecord } from "./index.ts";
import {
  createFileLogPrinter,
  createLogger,
  filterLogPrinter,
  type LogDestination,
} from "./index.ts";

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

it("preserves child properties and filters each destination independently", async () => {
  const dir = await makeTempDir();
  const file = join(dir, "nested", "events.jsonl");
  const events: PrintEvent[] = [];
  const logger = createLogger(
    filterLogPrinter(
      {
        print(event) {
          events.push(event);
        },
      },
      "debug",
    ),
    ["app"],
  );
  const child = logger.with({ name: "test" }).getChild("child");
  child.trace("ignored");
  child.debug("debug");
  child.warn("Hello {name}");
  expect(events).toHaveLength(2);
  await writeEvents({ file, level: "warn" }, ...events);
  expect(JSON.parse(await readFile(file, "utf8"))).toMatchObject({
    category: ["app", "child"],
    message: "Hello test",
    properties: { name: "test" },
    level: "warning",
  });
});

function logEvent(
  message: string,
  category = ["command"],
  overrides: Partial<LogRecord> = {},
): PrintEvent {
  return {
    type: "log",
    record: {
      level: "info",
      kind: "message",
      category,
      message,
      rawMessage: message,
      properties: {},
      timestamp: Date.now(),
      ...overrides,
    },
  };
}

async function writeEvents(destination: LogDestination, ...events: PrintEvent[]) {
  const printer = createFileLogPrinter(destination);
  try {
    for (const event of events) await printer.print(event);
  } finally {
    await printer.close();
  }
}

it("appends by default and truncates when append is false", async () => {
  const root = await makeTempDir();
  const appendPath = join(root, "append.jsonl");
  const overwritePath = join(root, "overwrite.jsonl");

  for (let i = 0; i < 2; i++) {
    await writeEvents({ file: appendPath }, logEvent("entry"));
    await writeEvents({ file: overwritePath, append: false }, logEvent("entry"));
  }

  const appended = (await readFile(appendPath, "utf8")).trim().split("\n");
  const overwritten = (await readFile(overwritePath, "utf8")).trim().split("\n");
  expect(appended).toHaveLength(2);
  expect(overwritten).toHaveLength(1);
});

it("formats text logs without ANSI escape codes and preserves multiline messages and properties", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-11-27T01:56:00.123Z"));
  const root = await makeTempDir();
  const logPath = join(root, "app.log");

  await writeEvents(
    { file: logPath, format: "text" },
    logEvent("\u001b[31mLine one\u001b[0m\nLine two", ["tool"], {
      level: "warning",
      properties: { beta: 2, alpha: "\u001b[32mclean\u001b[0m" },
    }),
  );
  const content = await readFile(logPath, "utf8");
  expect(content).not.toContain("\u001b[");
  expect(content).toBe(
    [
      "2026-11-27T01:56:00.123Z WARNING [tool] Line one",
      "  Line two",
      "  alpha: clean",
      "  beta: 2",
      "",
    ].join("\n"),
  );
});

it("creates log files lazily only when at least one log record matches", async () => {
  const root = await makeTempDir();
  const filePath = join(root, "unused.jsonl");
  const dirPath = join(root, "unused-dir");

  const events: PrintEvent[] = [logEvent("below threshold", ["quiet"], { level: "debug" })];
  await writeEvents({ file: filePath, level: "info" }, ...events);
  await writeEvents({ dir: dirPath, level: "warning" }, ...events);
  await expect(stat(filePath)).rejects.toMatchObject({ code: "ENOENT" });
  await expect(stat(dirPath)).rejects.toMatchObject({ code: "ENOENT" });
});

it("writes one file per invocation inside dir with collision avoidance", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-11-27T01:56:00.123Z"));
  const root = await makeTempDir();
  const logDir = join(root, "runs");

  for (let i = 0; i < 2; i++)
    await writeEvents({ dir: logDir }, logEvent("hello", ["mycli", "deploy"]));
  const files = (await readdir(logDir)).sort();
  expect(files).toEqual([
    `2026-11-27-06960-mycli-deploy-${process.pid}-1.jsonl`,
    `2026-11-27-06960-mycli-deploy-${process.pid}.jsonl`,
  ]);
  for (const file of files) {
    const parsed = JSON.parse((await readFile(join(logDir, file), "utf8")).trim()) as LogRecord;
    expect(parsed).toMatchObject({ category: ["mycli", "deploy"], message: "hello" });
  }
});

it("uses .log extension for text format in dir and supports custom filename builders", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-11-27T01:56:00.000Z"));
  const root = await makeTempDir();
  const textDir = join(root, "text-runs");
  const customDir = join(root, "custom-runs");

  const event = logEvent("compiled", ["build"]);
  await writeEvents({ dir: textDir, format: "text" }, event);
  await writeEvents(
    {
      dir: customDir,
      filename: ({ category, pid }) => `${category.join("_")}-${pid}.custom.jsonl`,
    },
    event,
  );
  expect(await readdir(textDir)).toEqual([`2026-11-27-06960-build-${process.pid}.log`]);
  expect(await readdir(customDir)).toEqual([`build-${process.pid}.custom.jsonl`]);
});

it("rejects dynamic filename returning traversal segments", async () => {
  const root = await makeTempDir();

  await expect(
    writeEvents({ dir: join(root, "logs"), filename: () => "../bad.jsonl" }, logEvent("hello")),
  ).rejects.toBeInstanceOf(TypeError);
});

it("serializes concurrent writes and closes only after all accepted writes settle", async () => {
  const dir = await makeTempDir();
  const printer = createFileLogPrinter({ dir }, { mode: "async" });
  const messages = Array.from({ length: 50 }, (_, i) => String(i));
  const writes = messages.map((message) => printer.print(logEvent(message)));
  await Promise.all([printer.close(), printer.close()]);
  const files = await readdir(dir);
  expect(files).toHaveLength(1);
  const lines = (await readFile(join(dir, files[0]!), "utf8")).trim().split("\n");
  expect(lines.map((line) => JSON.parse(line).message)).toEqual(messages);
  await Promise.all(writes);
});

it.each(["sync", "async"] as const)(
  "reports filtered file failures through flush (%s)",
  async (mode) => {
    const dir = await makeTempDir();
    const printer = createFileLogPrinter({ file: dir }, { mode });
    const logger = createLogger(filterLogPrinter(printer, "info"));
    logger.info("one");
    await expect(logger.flush()).rejects.toMatchObject({ code: "EISDIR" });
    await printer.close();
  },
);

it("includes a logger burst when immediately closing the file printer", async () => {
  const dir = await makeTempDir();
  const printer = createFileLogPrinter({ dir }, { mode: "async" });
  const log = createLogger(printer);
  for (let i = 0; i < 10; i++) log.info(String(i));
  await printer.close();
  await log.flush();
  const files = await readdir(dir);
  expect(files).toHaveLength(1);
  const text = await readFile(join(dir, files[0]!), "utf8");
  expect(text.trim().split("\n")).toHaveLength(10);
});

it.each(["sync", "async"] as const)(
  "keeps accepted records when closing immediately through nested filters (%s)",
  async (mode) => {
    const file = join(await makeTempDir(), "filtered.jsonl");
    const printer = createFileLogPrinter({ file }, { mode });
    const log = createLogger(filterLogPrinter(filterLogPrinter(printer, "info"), "warn"));
    const messages = Array.from({ length: 10 }, (_, i) => String(i));
    for (const message of messages) {
      log.info("hidden");
      log.warn(message);
    }
    await printer.close();
    await log.flush();
    expect(
      (await readFile(file, "utf8"))
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line).message),
    ).toEqual(messages);
  },
);

it.each(["exit", "throw"])(
  "preserves the entire file log on abrupt termination (%s)",
  async (mode) => {
    const dir = await makeTempDir();
    const result = spawnSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `
 import {createFileLogPrinter,createLogger,filterLogPrinter} from ${JSON.stringify(new URL("./index.ts", import.meta.url).href)};
 const file=createFileLogPrinter({dir:process.argv[1]});
 const log=createLogger(filterLogPrinter(file,"info"));
 for(let i=0;i<4;i++)log.info(String(i));
 log.fatal(new Error("failed"));
 if(process.argv[2]==="exit")process.exit(1);
 throw new Error("uncaught");
 `,
        dir,
        mode,
      ],
      { encoding: "utf8" },
    );
    expect(result.status, result.stderr).toBe(1);
    const files = await readdir(dir);
    expect(files, result.stderr).toHaveLength(1);
    const lines = (await readFile(join(dir, files[0]!), "utf8")).trim().split("\n");
    expect(lines.map((line) => JSON.parse(line).message)).toEqual(["0", "1", "2", "3", "failed"]);
  },
);
