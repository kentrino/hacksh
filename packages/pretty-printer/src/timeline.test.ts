import { renderToString } from "ink";
import { stripVTControlCharacters } from "node:util";
import { expect, it } from "vite-plus/test";
import { createPlainPrinter } from "@hacksh/plain-printer";
function memoryWriters() {
  const stdout: string[] = [];
  const stderr: string[] = [];
  return {
    stdout,
    stderr,
    writers: {
      stdout: { write: (value: string) => void stdout.push(value) },
      stderr: { write: (value: string) => void stderr.push(value) },
    },
  };
}

it.each([true, false])("shares scoped plain lines with the timeline (color %s)", async (color) => {
  const { LogHistory } = await import("@hacksh/ui");
  const { projectRunEvent } = await import("./run-actions.ts");
  const history = new LogHistory();
  const { writers, stderr } = memoryWriters();
  const plain = createPlainPrinter({ ...writers, color });
  const api = { name: "API", id: "a" },
    build = { name: "Build", id: "b" };
  const base = {
    timestamp: 0,
    category: ["demo"],
    properties: {},
    level: "info",
    kind: "step",
    rawMessage: "",
    message: "Build",
    scope: [api],
  } as const;
  for (const record of [
    { ...base, message: "API", scope: [], branch: { type: "group", id: "a" } },
    { ...base, branch: { type: "step-start", id: "b" } },
    { ...base, scope: [api, build], level: "debug", kind: "message", message: "details" },
    { ...base, scope: [api, build], level: "warning", kind: "message", message: "check\nagain" },
    { ...base, branch: { type: "step-end", id: "b", durationMs: 1500, success: false } },
  ] as const) {
    const event = { type: "log", record } as const;
    await plain.print(event);
    projectRunEvent(event, { color, hideVerbose: true }, history);
  }
  expect(stderr.join("")).toBe(history.allLines.map((row) => row.text).join("\n") + "\n");
  for (const row of history.allLines) {
    const screen = renderToString(row.render!(), { columns: 100 });
    expect(stripVTControlCharacters(screen)).toBe(stripVTControlCharacters(row.text));
  }
  expect(history.lines).toHaveLength(4);
  if (!color)
    expect(history.lines.map((row) => row.text)).toEqual([
      "[API] → Build",
      "[API › Build] ▲ check",
      "[API › Build] again",
      "[API] ✘ Build (1.5s)",
    ]);
});
