import { expect, it } from "vite-plus/test";
import { plain, createUI } from "./ui.ts";
import { type PrintEvent } from "./printer-api.ts";

function recordingUI() {
  const events: PrintEvent[] = [];
  const ui = createUI({
    printer: {
      print(event) {
        events.push(event);
      },
    },
  });
  return { ui, events };
}

it("uses the current async step as the parent of nested tasks", async () => {
  const { ui, events } = recordingUI();
  await Promise.all(
    ["one", "two"].map((name) =>
      ui.logger.group("group").step(name, async () => {
        await Promise.resolve();
        const task = ui.task("Build", { details: { target: name } });
        const child = task.task("Upload");
        child.line(name, { stream: "stderr" });
        child.success();
        task.success();
      }),
    ),
  );
  await ui.flush();
  for (const name of ["one", "two"]) {
    const line = events.find((e) => e.type === "task" && e.record.message === name);
    expect(line).toMatchObject({
      type: "task",
      stream: "stderr",
      record: { scope: [{ name: "group" }, { name }, { name: "Build" }, { name: "Upload" }] },
    });
  }
});

it("marks a failure message as an error", async () => {
  const { ui, events } = recordingUI();
  ui.task("Build").fail("network");
  await ui.flush();
  expect(events).toContainEqual(
    expect.objectContaining({
      type: "task",
      record: expect.objectContaining({ message: "network", level: "error" }),
    }),
  );
});

it("rejects writes to a completed task", async () => {
  const { ui } = recordingUI();
  const task = ui.task("Build");
  task.success();
  expect(() => task.line("late")).toThrow("ended");
  await ui.flush();
});

it("reports linear rendering, per-stream colors and changes in width", () => {
  const stdout = { columns: 60, write() {} };
  const ui = plain({ stdout, color: { stdout: true, stderr: false } });
  expect(ui.capabilities.rich).toBe(false);
  expect(ui.capabilities.stdout.color).toBe(true);
  expect(ui.capabilities.stderr.color).toBe(false);
  stdout.columns = 42;
  expect(ui.capabilities.stdout.columns).toBe(42);
});

it("skips open parents and children on flush", async () => {
  const { ui, events } = recordingUI();
  ui.task("Build").task("Fetch");
  await ui.flush();
  const skipped = events.flatMap((event) =>
    event.type === "task" && event.record.branch?.type === "step-end" && event.record.branch.skipped
      ? [event.record.message]
      : [],
  );
  expect(skipped).toEqual(["Fetch", "Build"]);
});

function linearUI() {
  const streams = { out: "", err: "" };
  const ui = plain({
    color: false,
    stdout: {
      write(text) {
        streams.out += text;
      },
    },
    stderr: {
      write(text) {
        streams.err += text;
      },
    },
  });
  return { ui, streams };
}

it("keeps transient updates out of linear task output", async () => {
  const { ui, streams } = linearUI();
  const task = ui.task("Build");
  task.update("busy");
  task.task("Fetch").line("progress");
  await ui.flush();
  expect(streams.err).not.toContain("busy");
  expect(streams.err).toContain("[Build › Fetch] progress");
  expect(streams.err.match(/\(skipped\)/g)).toHaveLength(2);
  expect(streams.out).toBe("");
});

it("keeps notices and raw diagnostics separate from results", async () => {
  const { ui, streams } = linearUI();
  ui.notice({ title: "Check", tone: "warning", details: { count: 2 }, lines: ["retry"] });
  await ui.raw("exact", { stream: "stderr" });
  ui.output.println("result");
  await ui.flush();
  expect(streams.out).toBe("result\n");
  expect(streams.err).toContain("Check");
  expect(streams.err).toContain("retry\nexact");
});

it("serializes raw writes behind pending logs", async () => {
  const seen: string[] = [];
  const ui = createUI({
    printer: {
      async print(event) {
        if (event.type === "log") await Promise.resolve();
        seen.push(event.type);
      },
    },
  });
  ui.logger.info("before");
  await ui.raw("x");
  expect(seen).toEqual(["log", "raw"]);
  await ui.flush();
});

it("rejects a raw write when the printer fails", async () => {
  const ui = createUI({
    printer: {
      async print() {
        throw new Error("io failure");
      },
    },
  });
  await expect(ui.raw("bad")).rejects.toThrow("io failure");
  await ui.flush();
});

it("restores the terminal when suspended work throws", async () => {
  const { ui } = recordingUI();
  await expect(
    ui.suspend(async () => {
      await expect(ui.wait(() => 1, { message: "busy" })).rejects.toThrow("terminal");
      throw new Error("editor failed");
    }),
  ).rejects.toThrow("editor failed");
  expect(await ui.wait(() => 2, { message: "ok" })).toBe(2);
  await ui.flush();
});
