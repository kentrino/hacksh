import { mkdtemp, readdir, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vite-plus/test";
import type { PrintEvent, LogRecord } from "@hacksh/printer";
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
  await writeEvents({ file, level: "warning" }, ...events);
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

  const events: PrintEvent[] = [
    { type: "output", kind: "text", text: "just output" },
    logEvent("below threshold", ["quiet"], { level: "debug" }),
  ];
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
