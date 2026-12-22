import { expect, it } from "vite-plus/test";
import { openTerminal } from "../../../scripts/test-support/terminal.ts";

const entry = new URL("./fixtures/log-tree.ts", import.meta.url);
async function clickBranch(term: ReturnType<typeof openTerminal>, label: string) {
  await term.waitFor(label);
  expect(term.lines().filter((line) => line.includes(label))).toHaveLength(1);
  await term.click(label);
}

it("keeps the tree and timeline in sync while steps finish and the viewport changes", async () => {
  const term = openTerminal(entry, { cols: 32, rows: 18, env: { NO_COLOR: "1", ASK: "1" } });
  await term.waitFor("Build");
  expect(term.screen()).not.toContain("compiled");
  await clickBranch(term, "Build");
  await term.waitFor("compiled");
  expect(term.screen()).not.toContain("detail");
  await clickBranch(term, "API");
  await expect.poll(term.screen).not.toContain("compiled");
  term.send("p");
  await term.waitFor("[API › Ship] 日本語");
  expect(term.screen()).not.toContain("tail");
  term.resize(70, 18);
  await term.waitFor("tail");
  term.send("v");
  await term.waitFor("trace-line");
  term.send("n");
  await term.waitFor("Label?");
  term.send("pv\r");
  await term.waitFor("[API › Ship] answer=pv");
  await term.waitFor("caught");
  expect(term.screen()).toContain("[API] ✘ Ship");
  expect(term.screen()).toContain("trace-line");
  term.send("p");
  await expect.poll(term.screen).not.toContain("[API]");
  await term.waitFor("trace-line");
  term.send("v");
  await expect.poll(term.screen).not.toContain("detail");
  expect(term.screen()).toContain("Outputs (1)");
  term.send("n");
  expect(await term.finish(0)).toMatch(/^\S+ +Label\?: pv\n\{\n  "value": 42\n\}$/u);
});

it("respects an explicit debug threshold in both views", async () => {
  const term = openTerminal(entry, { env: { DEMO_LOG_LEVEL: "debug" } });
  await clickBranch(term, "Build");
  await term.waitFor("detail");
  term.send("p");
  await term.waitFor("[API › Build]");
  term.send("v");
  term.send("n");
  await term.waitFor("caught");
  expect(term.screen()).toContain("detail");
  expect(term.screen()).not.toContain("trace-line");
  term.send("n");
  await term.finish(0);
});

it("keeps separate scroll positions on short screens and returns to the timeline tail", async () => {
  const term = openTerminal(entry, { cols: 45, rows: 7 });
  await term.waitFor("日本語");
  term.send("p");
  const earlier = "[API › Build] compiled";
  const tail = "[API › Ship] 日本語";
  async function expectTimelineAt(show: string, hide: string) {
    await term.waitFor(show);
    expect(term.screen()).not.toContain(hide);
  }
  await expectTimelineAt(tail, earlier);
  term.send("\x1b[5~");
  await expectTimelineAt(earlier, tail);
  term.send("p");
  await term.waitFor("日本語");
  expect(term.screen()).not.toContain("[API › Ship]");
  term.send("p");
  await expectTimelineAt(earlier, tail);
  term.send("\x1b[F");
  await expectTimelineAt(tail, earlier);
  term.send("n");
  await term.waitFor("caught");
  term.send("n");
  await term.finish(0);
});

it("switches standalone pretty logs to plain and restores the terminal on flush", async () => {
  const term = openTerminal(new URL("./fixtures/standalone-pretty.ts", import.meta.url));
  await term.waitFor("connected");
  term.send("p");
  await term.waitFor("[API] connected");
  term.send("n");
  expect(await term.finish(0)).toMatch(/^\[API\] connected\n.*done$/u);
  expect(term.terminal.modes.mouseTrackingMode).toBe("none");
});

it("retains the selected standalone tree folds and pending messages on flush", async () => {
  const term = openTerminal(new URL("./fixtures/standalone-pretty.ts", import.meta.url));
  await term.waitFor("connected");
  await clickBranch(term, "API");
  await expect.poll(term.screen).not.toContain("connected");
  term.send("n");
  const screen = await term.finish(0);
  expect(screen).toMatch(/^\S+ +API\n\S+ +done$/u);
  expect(screen).not.toContain("connected");
  expect(term.terminal.modes.mouseTrackingMode).toBe("none");
});
