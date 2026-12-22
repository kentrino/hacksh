import { renderToString } from "ink";
import { createElement } from "react";
import { it, expect } from "vite-plus/test";
import { finalTreeRows, LogHistory, reduceRun, RunView, type RunAction } from "./index.ts";
import { layout, type Disclosure } from "./layout.ts";

function frame(actions: RunAction[], open: number[] = [], width = 60) {
  const store = reduceRun(undefined, actions);
  return layout(store, width, 24, new Set(open), false, true, "logs", 0).lines.filter(
    (line) => line.text || line.rail,
  );
}

it("keeps a snapshot stable while interleaved child streams advance", () => {
  const a = {},
    b = {};
  const initial = reduceRun(undefined, [
    { type: "command", id: a, name: "node", invocation: "$ node a" },
    { type: "command", id: b, name: "node", invocation: "$ node b" },
  ]);
  const next = reduceRun(initial, [
    { type: "line", id: a, text: "one" },
    { type: "line", id: b, text: "two" },
    { type: "line", id: a, text: "three" },
  ]);
  expect(initial.history.get(a)).toEqual([]);
  expect(next.history.get(a)).toEqual(["one", "three"]);
  expect(next.history.get(b)).toEqual(["two"]);
});
it("keeps the invocation muted and highlights only the latest line until expanded", () => {
  const id = {};
  const actions: RunAction[] = [
    { type: "command", id, name: "node", invocation: "$ node render.mjs" },
    ...Array.from({ length: 7 }, (_, i) => ({ type: "line" as const, id, text: "Frame " + i })),
  ];
  const closed = frame(actions);
  expect(closed[0]?.text).toBe("▸ Running node");
  expect(closed[1]).toMatchObject({ text: "$ node render.mjs", tint: "gray" });
  expect(closed.filter((row) => row.background).map((row) => row.text)).toEqual(["Frame 6"]);
  const open = frame(actions, [0]);
  expect(open.filter((row) => row.background)).toHaveLength(5);
  expect(open[6]).toMatchObject({ rail: "│  ", text: "Frame 6", tint: "logText" });
  expect(open[7]).toEqual({ rail: "╰─╴", text: "", target: 0 });
  const finished: RunAction[] = [...actions, { type: "command-end", id, status: "done" }];
  expect(
    frame(finished)
      .slice(0, 2)
      .map((row) => row.text),
  ).toEqual(["✓ node", "$ node render.mjs"]);
  expect(frame(finished).some((row) => row.background)).toBe(false);
  expect(frame(finished, [0])[2]?.text).toBe("Frame 2");
});
it("wraps expanded metadata, shows latest trailing verbose inline, and joins partial results", () => {
  const actions: RunAction[] = [
    { type: "message", title: "Ready", details: ["日本語日本語"] },
    { type: "verbose", text: "debug" },
    { type: "output", text: "hello " },
    { type: "output", text: "world\n" },
  ];
  expect(frame(actions).some((line) => line.text.includes("Verbose"))).toBe(false);
  expect(frame(actions)[1]).toMatchObject({
    rail: "   ",
    text: "debug",
    background: true,
    tint: "logText",
  });
  expect(frame(actions, [0], 11).map((line) => (line.rail ?? "") + line.text)).toEqual([
    "▾ Ready",
    "│  日本語日",
    "╰─ 本語",
    "   debug",
    "▾ Outputs (2)",
    "│  hello wo",
    "│  rld",
    "╰─╴",
  ]);
});
it("aligns the input rail with choices and keeps the selected candidate visible", () => {
  const store = reduceRun(undefined, [
    {
      type: "prompt",
      prompt: {
        title: "Location",
        input: "japan",
        editing: true,
        choices: [{ label: "Sapporo", selected: true }],
        help: "Enter",
      },
    },
  ]);
  expect(renderToString(createElement(RunView, { store, color: false })).trimEnd()).toBe(
    "▸ Location\n│ › japan\n│ ❯ Sapporo\n╰ Enter",
  );
});

it("keeps nested array fields independent across siblings, messages and verbose logs", () => {
  const fields = {
    layers: [{ name: "sky" }, { name: "stars" }],
    "layers/0": { name: "literal" },
    empty: [],
  };
  const store = reduceRun(undefined, [
    { type: "message", title: "Scene", fields },
    { type: "message", title: "Copy", fields },
    { type: "verbose", text: "Pass", fields },
  ]);
  const opened = new Set<Disclosure>([0, 1]);
  const view = () => layout(store, 60, 80, opened, true, true, "logs", 0).lines;
  function toggle(label: string, occurrence = 0) {
    const target = view().filter((row) => row.text === label)[occurrence]?.target;
    if (target === undefined || target === "logs" || target === "outputs")
      throw new Error("Not expandable: " + label);
    if (!opened.delete(target)) opened.add(target);
  }
  toggle("▸ layers: [2]");
  toggle("▸ [0]: {1}");
  toggle("▸ layers/0: {1}");
  toggle("▸ Pass {3}");
  toggle("▸ layers: [2]", 1);
  toggle("▸ [1]: {1}", 1);
  const names = () =>
    view()
      .filter((row) => row.text.startsWith("name:"))
      .map((row) => row.text);
  expect(names()).toEqual(["name: sky", "name: literal", "name: stars"]);
  toggle("▾ Scene {3}");
  expect(names()).toEqual(["name: stars"]);
  toggle("▸ Scene {3}");
  expect(names()).toEqual(["name: sky", "name: literal", "name: stars"]);
  expect(view().find((row) => row.text === "empty: []")?.target).toBeUndefined();
});

it("updates a wait in its original position without modifying previous snapshots", () => {
  const id = {};
  const wait = { type: "wait", id, frame: 0, status: "active", message: "Loading" } as const;
  const start = reduceRun(undefined, [wait, { type: "message", title: "Details" }]);
  const progress = reduceRun(start, [{ ...wait, frame: 3, message: "Blending 60%" }]);
  const done = reduceRun(progress, [{ ...wait, status: "done", message: "Ready" }]);
  const titles = (store: typeof start) =>
    layout(store, 60, 20, new Set(), false, false, "logs", 0)
      .lines.slice(0, 2)
      .map((row) => row.text);
  expect(titles(start)).toEqual(["⠋ Loading", "Details"]);
  expect(titles(progress)).toEqual(["⠸ Blending 60%", "Details"]);
  expect(titles(done)).toEqual(["✓ Ready", "Details"]);
});

it("aligns sibling keys and keeps the outer rail through the final expanded property", () => {
  const store = reduceRun(undefined, [
    {
      type: "message",
      title: "Scene",
      fields: { seed: 42, canvas: { name: "空", size: { width: 960 } } },
    },
  ]);
  const rows = layout(
    store,
    60,
    24,
    new Set<Disclosure>([0, "field:0/1", "field:0/1/1"]),
    false,
    false,
    "logs",
    0,
  ).lines;
  expect(
    rows
      .filter((row) => row.target === 0 || row.tree !== undefined)
      .map((row) => (row.rail ?? "") + (row.tree ?? "") + row.text),
  ).toEqual([
    "▾ Scene {2}",
    "│    seed: 42",
    "│  ▾ canvas: {2}",
    "│    │   name: 空",
    "│    ╰ ▾ size: {1}",
    "│      ╰   width: 960",
    "╰─╴",
  ]);
});

it("dims only the count when a structured title wraps across rows", () => {
  const action = { type: "message", title: "Scene", fields: { seed: 42 } } as const;
  for (const open of [false, true]) {
    const rows = frame([action], open ? [0] : [], 9).filter((row) => row.suffixStyle);
    expect(rows.map((row) => row.text.slice(row.suffixStyle!.start)).join("")).toBe("{1}");
    expect(rows.map((row) => row.suffixStyle!.color)).toEqual(
      Array(2).fill(open ? "gray" : "blue"),
    );
  }
});

it("closes output section with standalone rail independent of keyboard focus and omits verbose header", () => {
  const store = reduceRun(undefined, [
    { type: "verbose", text: "trace" },
    { type: "output", text: "result\n" },
  ]);
  for (const focus of ["logs", "outputs"] as const) {
    const { lines } = layout(store, 40, 12, new Set(), true, true, focus, 0);
    expect(lines.map((row) => (row.rail ?? "") + row.text)).toEqual([
      "   trace",
      "▾ Outputs (1)",
      "│  result",
      "╰─╴",
    ]);
  }
  const empty = reduceRun(undefined, [{ type: "message", title: "Done" }]);
  expect(
    layout(empty, 40, 12, new Set(), false, true, "logs", 0).lines.map(
      (row) => (row.rail ?? "") + row.text,
    ),
  ).toEqual(["Done", "▾ Outputs (0)"]);
});

it("preserves verbose ordering across single-frame and multi-frame updates without mutating prior ranges", () => {
  const waitId = {};
  const cmdId = {};
  const actions: RunAction[] = [
    { type: "verbose", text: "boot-0" },
    { type: "verbose", text: "boot-1" },
    { type: "message", title: "start" },
    { type: "verbose", text: "mid-0" },
    { type: "output", text: "out\n" },
    { type: "prompt", prompt: undefined },
    { type: "verbose", text: "mid-1" },
    { type: "wait", id: waitId, frame: 0, status: "active", message: "waiting" },
    { type: "verbose", text: "after-wait-0" },
    { type: "wait", id: waitId, frame: 1, status: "done", message: "waited" },
    { type: "verbose", text: "after-wait-1" },
    { type: "command", id: cmdId, name: "node", invocation: "$ node x" },
    { type: "verbose", text: "after-cmd-0" },
    { type: "line", id: cmdId, text: "stdout line" },
    { type: "command-end", id: cmdId, status: "done" },
    { type: "verbose", text: "after-cmd-1" },
    { type: "line", text: "standalone" },
    { type: "verbose", text: "tail-0" },
    { type: "verbose", text: "tail-1" },
  ];

  const singleFrame = reduceRun(undefined, actions);
  let multiFrame = reduceRun(undefined, []);
  const rangeSnapshots: (typeof multiFrame.verboseRanges)[] = [];
  for (const action of actions) {
    multiFrame = reduceRun(multiFrame, [action]);
    rangeSnapshots.push(multiFrame.verboseRanges.map((r) => ({ ...r })));
  }

  expect(multiFrame.verboseRanges).toEqual(singleFrame.verboseRanges);
  expect(singleFrame.verboseRanges).toEqual([
    { position: 0, start: 0, end: 2 },
    { position: 1, start: 2, end: 4 },
    { position: 2, start: 4, end: 6 },
    { position: 3, start: 6, end: 8 },
    { position: 4, start: 8, end: 10 },
  ]);

  // Verify previous snapshot ranges were not mutated when extending a range.
  const first = reduceRun(undefined, [{ type: "verbose", text: "one" }]);
  const second = reduceRun(first, [{ type: "verbose", text: "two" }]);
  expect(first.verboseRanges).toEqual([{ position: 0, start: 0, end: 1 }]);
  expect(second.verboseRanges).toEqual([{ position: 0, start: 0, end: 2 }]);

  const renderFull = (store: typeof singleFrame) =>
    layout(store, 60, 40, new Set(), true, false, "logs", 0)
      .lines.slice(0, -1)
      .map((row) => (row.rail ?? "") + row.text);
  expect(renderFull(multiFrame)).toEqual(renderFull(singleFrame));
  expect(renderFull(singleFrame)).toEqual([
    "   boot-0",
    "   boot-1",
    "start",
    "   mid-0",
    "   mid-1",
    "✓ waited",
    "   after-wait-0",
    "   after-wait-1",
    "✓ node",
    "   $ node x",
    "   after-cmd-0",
    "   after-cmd-1",
    "│  standalone",
    "   tail-0",
    "   tail-1",
  ]);
});

it("overwrites trailing verbose in normal mode, clears on next log, and round-trips full history with multiline and fields", () => {
  const s1 = reduceRun(undefined, [
    { type: "message", title: "読み込み開始" },
    { type: "verbose", text: "seed = 42", fields: { seed: 42 } },
  ]);
  const s2 = reduceRun(s1, [
    {
      type: "verbose",
      text: "layers = 128\nwrapping-tail-line",
      details: ["detail A", "detail B"],
    },
  ]);
  const s3 = reduceRun(s2, [{ type: "message", title: "読み込み完了" }]);
  const s4 = reduceRun(s3, [{ type: "verbose", text: "post-0123456789" }]);

  const normalRows = (store: typeof s1, width = 40) =>
    layout(store, width, 20, new Set(), false, false, "logs", 0).lines.slice(0, -1);

  expect(normalRows(s1).map((r) => (r.rail ?? "") + r.text)).toEqual([
    "読み込み開始",
    "   seed = 42",
  ]);
  expect(normalRows(s1)[1]).toMatchObject({ background: true, tint: "logText", rail: "   " });

  // Overwrites in place with last wrapped line only.
  expect(normalRows(s2, 13).map((r) => (r.rail ?? "") + r.text)).toEqual([
    "読み込み開始",
    "   ail-line",
  ]);
  expect(normalRows(s2, 40).map((r) => (r.rail ?? "") + r.text)).toEqual([
    "読み込み開始",
    "   wrapping-tail-line",
  ]);

  // Next regular log removes the trailing verbose row and its black background completely.
  expect(normalRows(s3).map((r) => (r.rail ?? "") + r.text)).toEqual([
    "読み込み開始",
    "読み込み完了",
  ]);
  expect(normalRows(s3).some((r) => r.background)).toBe(false);

  // Full history expands both ranges in original positions, preserving details & fields expansion.
  const expanded = new Set<Disclosure>(["field:v0", "field:v1"]);
  const fullS3 = layout(s3, 40, 20, expanded, true, false, "logs", 0).lines.slice(0, -1);
  expect(fullS3.map((r) => (r.rail ?? "") + (r.tree ?? "") + r.text)).toEqual([
    "読み込み開始",
    "   ▾ seed = 42 {1}",
    "   │    seed: 42",
    "   ╰─╴",
    "   ▾ layers = 128",
    "   wrapping-tail-line",
    "   │  detail A",
    "   ╰─ detail B",
    "読み込み完了",
  ]);
  expect(fullS3[1]?.background).toBe(true);
  expect(fullS3[2]?.background).toBe(true);
  expect(fullS3[3]?.background).toBeUndefined();

  // Mid-run toggle with trailing verbose present (s4): full shows all, normal keeps only trailing last line.
  const fullS4 = layout(s4, 13, 20, new Set(), true, false, "logs", 0).lines.slice(0, -1);
  expect(fullS4.map((r) => (r.rail ?? "") + r.text)).toEqual([
    "読み込み開始",
    "   ▸ seed = 4",
    "   2 {1}",
    "   ▸ layers =",
    "    128",
    "   wrapping-t",
    "   ail-line",
    "読み込み完了",
    "   post-01234",
    "   56789",
  ]);
  expect(normalRows(s4, 13).map((r) => (r.rail ?? "") + r.text)).toEqual([
    "読み込み開始",
    "読み込み完了",
    "   56789",
  ]);
  const initialFull = renderToString(
    createElement(RunView, { store: s3, color: false, initialVerbose: true }),
  );
  expect(initialFull).toContain("seed = 42");
  expect(initialFull).toContain("layers = 128");
  expect(initialFull).not.toContain("Verbose");
});

it("marks only steps with folded content and uses triangles for groups", () => {
  const history = new LogHistory();
  const group = history.register({ id: "api", name: "API" });
  const build = history.register({ id: "build", name: "Build" }, group);
  const leaf = history.register({ id: "leaf", name: "Leaf" }, group);
  for (const branch of [build, leaf]) history.finish(branch, { success: true, durationMs: 100 });
  const store = reduceRun(
    undefined,
    [
      { type: "message", title: group.name, branch: group },
      { type: "message", title: build.name, parent: group, branch: build },
      { type: "message", title: "compiled", parent: build },
      { type: "message", title: leaf.name, parent: group, branch: leaf },
    ],
    history,
  );
  const rows = () => finalTreeRows(history, store, 80);
  expect(rows().map((row) => row.text)).toEqual(["▾ API", "✔ Build (0.1s) …", "✔ Leaf (0.1s)"]);
  expect(rows()[1]?.suffixStyle?.color).toBe("subtleGray");
  build.collapsed = false;
  expect(rows().map((row) => row.text)).toEqual([
    "▾ API",
    "✔ Build (0.1s)",
    "compiled",
    "✔ Leaf (0.1s)",
  ]);
  group.collapsed = true;
  expect(rows().map((row) => row.text)).toEqual(["▸ API"]);
});

it("keeps a failed step expanded with its error mark and diagnostic", () => {
  const history = new LogHistory();
  const step = history.register({ id: "ship", name: "Ship" });
  history.finish(step, { success: false, durationMs: 200 });
  const store = reduceRun(
    undefined,
    [
      { type: "message", title: step.name, branch: step },
      { type: "message", title: "broken", parent: step },
    ],
    history,
  );
  expect(finalTreeRows(history, store, 80).map((row) => row.text)).toEqual([
    "✘ Ship (0.2s)",
    "broken",
  ]);
});

it("extends the tree rail when a sibling follows a failed step", () => {
  const history = new LogHistory();
  const group = history.register({ id: "api", name: "API" });
  const step = history.register({ id: "ship", name: "Ship" }, group);
  history.finish(step, { success: false, durationMs: 200 });
  const store = reduceRun(
    undefined,
    [
      { type: "message", title: group.name, branch: group },
      { type: "message", title: step.name, parent: group, branch: step },
      { type: "message", title: "broken", parent: step },
    ],
    history,
  );
  expect(
    finalTreeRows(history, store, 80)
      .slice(1)
      .map((row) => row.rail),
  ).toEqual(["└─ ", "   └─ "]);
  const next = reduceRun(store, [{ type: "message", title: "caught", parent: group }], history);
  expect(
    finalTreeRows(history, next, 80)
      .slice(1)
      .map((row) => row.rail),
  ).toEqual(["├─ ", "│  └─ ", "└─ "]);
});
