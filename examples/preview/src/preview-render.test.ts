import { expect, it, vi } from "vite-plus/test";
import {
  createStubExec,
  createStubPrompter,
  createStubStdin,
  runTestCommand,
} from "hacksh/testing";
import { preview } from "./preview.ts";

// Skip the example's simulated loading time. The terminal test uses real timers.
vi.mock("node:timers/promises", async (load) => ({
  ...(await load<typeof import("node:timers/promises")>()),
  setTimeout: async () => undefined,
}));

it("renders a named scene without prompts", async () => {
  const exec = createStubExec(() => ({ stdout: "" }));
  const result = await runTestCommand(preview, ["render", "-y", "-n", "Dawn"], { exec });
  expect(result.exitCode).toBe(0);
  expect(exec.calls).toHaveLength(1);
  expect(JSON.stringify(result.events)).toContain("Rendered Dawn over Sapporo");
});

async function renderScene(confirmed: boolean) {
  const prompt = createStubPrompter([
    { kind: "select", value: "Rose & amber" },
    { kind: "autocomplete", value: "Sapporo, Japan" },
    { kind: "text", value: "Moon" },
    { kind: "confirm", value: confirmed },
  ]);
  const exec = createStubExec(() => ({ stdout: "" }));
  const result = await runTestCommand(preview, ["render"], {
    prompt,
    exec,
    stdin: createStubStdin("", { isTTY: true }),
    stdout: { isTTY: true, write() {} },
    stderr: { isTTY: true, write() {} },
  });
  expect(result.exitCode).toBe(0);
  const lines = result.events.flatMap((event) =>
    event.type === "output" && event.kind === "text" ? [event.text] : [],
  );
  return { prompt, exec, lines, events: result.events };
}

it("asks only the scene questions and defaults to rendering", async () => {
  const { prompt } = await renderScene(false);
  expect(prompt.calls.map((call) => call.kind)).toEqual([
    "select",
    "autocomplete",
    "text",
    "confirm",
  ]);
  expect(prompt.calls.at(-1)).toMatchObject({ options: { initialValue: true } });
});

it("renders the chosen scene after confirmation", async () => {
  const { exec, lines } = await renderScene(true);
  expect(exec.calls).toHaveLength(1);
  expect(lines).toEqual([
    expect.stringMatching(/[▓█]/u),
    "Rendered Moon over Sapporo, Japan in Rose & amber\n",
  ]);
});

it("cancels before loading or starting the renderer", async () => {
  const { exec, lines, events } = await renderScene(false);
  expect(exec.calls).toHaveLength(0);
  expect(lines).toEqual(["Render cancelled.\n"]);
  expect(events.some((event) => event.type === "wait")).toBe(false);
});
