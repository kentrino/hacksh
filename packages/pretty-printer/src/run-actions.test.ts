import { LogHistory } from "@hacksh/ui";
import { expect, it } from "vite-plus/test";
import { groupExecEvent } from "@hacksh/plain-printer";
import { projectRunEvent } from "./run-actions.ts";
import type { LogPrintEvent } from "@hacksh/plain-printer";

const options = { color: false, hideVerbose: true };
const log: LogPrintEvent = {
  type: "log",
  record: {
    level: "debug",
    kind: "message",
    message: "scene\nsecond",
    rawMessage: "scene\nsecond",
    category: ["test"],
    properties: { palette: "indigo" },
    timestamp: 0,
  },
};

it("keeps folded debug records in the view but out of captured diagnostics", () => {
  const folded = projectRunEvent(log, options);
  expect(folded.logs).toEqual([]);
  expect(folded.actions).toMatchObject([
    { type: "verbose", details: ["second"], fields: { palette: "indigo" } },
  ]);
  const visible = projectRunEvent(log, { ...options, hideVerbose: false });
  expect(visible.actions[0]?.type).toBe("message");
  expect(visible.logs[0]).toContain("scene");
});

it("keeps structured info separate from decorated log lines", () => {
  const result = projectRunEvent({ ...log, record: { ...log.record, level: "info" } }, options);
  expect(result.actions).toMatchObject([
    { type: "message", title: "scene", details: ["second"], fields: { palette: "indigo" } },
  ]);
  expect(result.logs[0]).toContain("[test] scene");
});

it("groups child output with the command and keeps cwd free of terminal decorations", () => {
  const id = {};
  const start = projectRunEvent(
    groupExecEvent(
      {
        type: "exec",
        phase: "start",
        command: { file: "bin/node", args: [], cwd: "project" },
        stdio: { stdin: "ignore", stdout: "print", stderr: "pipe" },
        interactive: false,
      },
      id,
    ),
    { ...options, color: true },
  );
  const line = projectRunEvent(
    groupExecEvent({ type: "exec-output", stream: "stdout", text: "child" }, id),
    options,
  );
  const command = start.actions[0];
  const output = line.actions[0];
  expect(command?.type === "command" && command.id).toBe(id);
  expect(command).toMatchObject({
    name: "node",
    details: [expect.stringMatching(/^  cwd: .*project/)],
  });
  expect(output?.type === "line" && output.id).toBe(id);
  expect(line.output).toBeUndefined();
});

it("preserves partial stdout without adding a newline", () => {
  expect(projectRunEvent({ type: "output", kind: "text", text: "partial" }, options)).toEqual({
    actions: [{ type: "output", text: "partial" }],
    output: "partial",
    logs: [],
  });
});

it("keeps progress on the live branch without retaining ticks", () => {
  const history = new LogHistory();
  const scope = [
    { id: "a", name: "Build" },
    { id: "b", name: "Fetch" },
  ];
  const record = { ...log.record, level: "info" as const, scope, message: "a\n\x1b[31mb" };
  const result = projectRunEvent({ type: "task", update: true, record }, options, history);
  const branch = history.branches.get("b")!;
  expect(branch.progress).toBe("a b");
  expect(result.logs).toEqual([]);
  expect(history.allLines).toEqual([]);
});

it("clears progress without failing the parent when a step is skipped", () => {
  const history = new LogHistory();
  const parent = history.register({ id: "a", name: "Build" });
  const branch = history.register({ id: "b", name: "Fetch" }, parent);
  branch.progress = "pending";
  history.finish(branch, { skipped: true, success: false, durationMs: 0 });
  expect(branch.progress).toBeUndefined();
  expect(parent.failedChild).toBeFalsy();
});

function messageEvent(
  message: string,
  properties: LogPrintEvent["record"]["properties"] = {},
): LogPrintEvent {
  return {
    type: "log",
    record: {
      level: "info",
      kind: "message",
      message,
      rawMessage: message,
      category: [],
      properties,
      timestamp: 0,
    },
  };
}

it("limits prompt context to the three most recent visible events", () => {
  const history = new LogHistory();
  for (const message of ["old", "first", "second", "third"]) {
    projectRunEvent(messageEvent(message), options, history);
  }
  const hidden = messageEvent("hidden");
  hidden.record.level = "debug";
  projectRunEvent(hidden, options, history);
  expect(history.promptContext).toEqual(
    ["first", "second", "third"].map((text) => expect.stringContaining(text)),
  );
});

it("keeps multiline details in the timeline and only the heading in prompt context", () => {
  const history = new LogHistory();
  const event = messageEvent("settings\nmore", { palette: "indigo" });
  projectRunEvent(event, options, history);
  expect(history.promptContext).toEqual([expect.stringContaining("settings")]);
  expect(history.promptContext[0]).not.toMatch(/more|palette|indigo/);
  const timeline = history.lines.map((row) => row.text).join("\n");
  expect(timeline).toContain("more");
  expect(timeline).toContain("indigo");
});
