import { renderToString } from "ink";
import { createElement } from "react";
import { it, expect } from "vite-plus/test";
import { reduceRun, RunView, type RunAction } from "./index.ts";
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
it("wraps expanded metadata, keeps verbose folded and joins partial results", () => {
  const actions: RunAction[] = [
    { type: "message", title: "Ready", details: ["日本語日本語"] },
    { type: "verbose", text: "debug" },
    { type: "output", text: "hello " },
    { type: "output", text: "world\n" },
  ];
  expect(frame(actions)[1]?.text).toBe("▸ Verbose (1)");
  expect(frame(actions, [0], 11).map((line) => (line.rail ?? "") + line.text)).toEqual([
    "▾ Ready",
    "│  日本語日",
    "╰─ 本語",
    "▸ Verbose (1)",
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
    if (target === undefined || target === "logs" || target === "verbose" || target === "outputs")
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
    const rows = frame([action], open ? [0] : [], 9).filter((row) => row.countStyle);
    expect(rows.map((row) => row.text.slice(row.countStyle!.start)).join("")).toBe("{1}");
    expect(rows.map((row) => row.countStyle!.color)).toEqual(Array(2).fill(open ? "gray" : "blue"));
  }
});

it("closes verbose and output sections with standalone rails independent of keyboard focus", () => {
  const store = reduceRun(undefined, [
    { type: "verbose", text: "trace" },
    { type: "output", text: "result\n" },
  ]);
  for (const focus of ["verbose", "outputs"] as const) {
    const { lines } = layout(store, 40, 12, new Set(), true, true, focus, 0);
    expect(lines.map((row) => (row.rail ?? "") + row.text)).toEqual([
      "▾ Verbose (1)",
      "│  trace",
      "╰─╴",
      "▾ Outputs (1)",
      "│  result",
      "╰─╴",
    ]);
  }
});
