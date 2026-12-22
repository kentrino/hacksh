import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vite-plus/test";
import { defineCommand, runCommand } from "./index.ts";
import { plain, createUI, type UI } from "./ui.ts";
import { type PrintEvent } from "./printer-api.ts";

function reportFixture() {
  const template = plain();
  const raw = vi.fn(async () => {});
  const notice = vi.fn();
  const println = vi.fn();
  const flush = vi.fn(async () => {});
  const ui: UI = { ...template, raw, notice, flush, output: { ...template.output, println } };
  const command = defineCommand({ name: "demo", version: "1.2", run() {} });
  return { ui, command, raw, notice, println, flush };
}

it("writes help as raw stdout", async () => {
  const { ui, command, raw, println, flush } = reportFixture();
  await runCommand(command, ["--help"], { ui });
  expect(raw).toHaveBeenCalledWith(expect.stringContaining("demo"), { stream: "stdout" });
  expect(println).not.toHaveBeenCalled();
  expect(flush).toHaveBeenCalledExactlyOnceWith({ keepLogs: false });
});

it("prints the version as a result", async () => {
  const { ui, command, println, flush } = reportFixture();
  await runCommand(command, ["--version"], { ui });
  expect(println).toHaveBeenCalledWith("1.2");
  expect(flush).toHaveBeenCalledExactlyOnceWith({ keepLogs: false });
});

it("keeps error notices and usage on stderr even at fatal log level", async () => {
  const { ui, command, raw, notice, flush } = reportFixture();
  await runCommand(command, ["--unknown"], { ui, logLevel: "fatal" });
  expect(notice).toHaveBeenCalledWith(expect.objectContaining({ tone: "error" }));
  expect(raw).toHaveBeenLastCalledWith(expect.any(String), { stream: "stderr" });
  expect(flush).toHaveBeenCalledExactlyOnceWith({ keepLogs: true });
});

it("uses custom input and progress handlers and flushes on failure", async () => {
  const base = plain();
  const flush = vi.fn(async () => {});
  const confirm = vi.fn(async () => true);
  const ui: UI = {
    ...base,
    flush,
    prompt: Object.assign(base.prompt, { confirm }),
    wait: async (work) => work(),
  };
  await expect(
    runCommand(
      defineCommand({
        name: "demo",
        async run(ctx) {
          expect(await ctx.prompt.confirm({ message: "Ready?" })).toBe(true);
          expect(await ctx.wait(() => 42, { message: "testing" })).toBe(42);
          throw new Error("problem");
        },
      }),
      [],
      { ui },
    ),
  ).rejects.toThrow("problem");
  expect(confirm).toHaveBeenCalledOnce();
  expect(flush).toHaveBeenCalledWith({ keepLogs: true });
});

it("renders redacted process output as nested tasks including dry runs", async () => {
  const events: PrintEvent[] = [];
  const ui = createUI({
    printer: {
      print(event) {
        events.push(event);
      },
    },
  });
  const command = defineCommand({
    name: "build",
    async run({ logger, exec }) {
      await logger.step("Build", async () => {
        await exec(process.execPath, ["-e", "console.log('ready-1234')"], {
          stdout: "print",
          redact: ["1234"],
        });
        await exec("fake", [], { dryRun: true });
      });
    },
  });
  expect(await runCommand(command, [], { ui })).toBe(0);
  expect(JSON.stringify(events)).not.toContain("ready-1234");
  expect(
    events.some(
      (e) =>
        e.type === "task" &&
        e.record.message.startsWith("command: ") &&
        e.record.message.includes("ready-***"),
    ),
  ).toBe(true);
  expect(events).toContainEqual(
    expect.objectContaining({
      type: "task",
      stream: "stdout",
      record: expect.objectContaining({
        message: "ready-***",
        scope: [
          expect.objectContaining({ name: "Build" }),
          expect.objectContaining({ name: expect.stringContaining("$ ") }),
        ],
      }),
    }),
  );
  expect(
    events.some(
      (e) => e.type === "task" && e.record.branch?.type === "step-end" && e.record.branch.skipped,
    ),
  ).toBe(true);
});

it("keeps the file sink upstream of filtering and excludes UI-only events", async () => {
  const dir = await mkdtemp(join(tmpdir(), "ui-log-"));
  try {
    const file = join(dir, "run.jsonl");
    let text = "";
    const ui = plain({
      stderr: {
        write(chunk) {
          text += chunk;
        },
      },
    });
    const root = defineCommand({
      name: "deploy",
      async run(ctx) {
        ctx.logger.trace("file only");
        ctx.notice({ title: "warning", tone: "warning" });
        ctx.task("visible").success();
        await ctx.raw("raw", { stream: "stderr" });
      },
    });
    await runCommand(root, [], { ui, logLevel: "fatal", log: { file } });
    expect(text).not.toContain("file only");
    expect(text).toContain("warning");
    expect(text).toContain("visible");
    expect(text).toContain("raw");
    expect(JSON.parse(await readFile(file, "utf8"))).toMatchObject({
      message: "file only",
      category: ["deploy"],
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

it("rejects a printer with flush before invoking a command", async () => {
  const run = vi.fn();
  const ui = { print() {}, async flush() {} };
  // @ts-expect-error A printer does not implement the UI operations.
  await expect(runCommand(defineCommand({ name: "demo", run }), [], { ui })).rejects.toThrow(
    "hacksh/ui",
  );
  expect(run).not.toHaveBeenCalled();
});

it("preserves elapsed time when forwarding timed steps to a custom logger", async () => {
  const base = plain();
  const success = vi.fn();
  const ui = { ...base, logger: Object.assign(base.logger, { success }) };
  await runCommand(
    defineCommand({
      name: "demo",
      async run({ logger }) {
        await logger.step("Compile", async () => {});
      },
    }),
    [],
    { ui },
  );
  expect(success).toHaveBeenCalledWith(
    "Compile",
    expect.objectContaining({ durationMs: expect.any(Number) }),
  );
});
