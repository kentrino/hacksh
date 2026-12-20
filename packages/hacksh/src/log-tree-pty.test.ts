import { expect, it } from "vite-plus/test";
import { openTerminal } from "../../../scripts/test-support/terminal.ts";

const entry = new URL("./fixtures/log-tree.ts", import.meta.url);
it("keeps the tree and timeline in sync while steps finish and the viewport changes", async () => {
  const term = openTerminal(entry, { cols: 32, rows: 18, env: { NO_COLOR: "1", ASK: "1" } });
  await term.waitFor("▶ ✔ Build");
  expect(term.screen()).not.toContain("compiled");
  await term.click("▶ ✔ Build");
  await term.waitFor("compiled");
  expect(term.screen()).not.toContain("detail");
  await term.click("▼ API");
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
  await term.waitFor("[API] ✘ Ship");
  expect(term.screen()).toContain("trace-line");
  term.send("p");
  await term.waitFor("▼ ✘ Ship");
  await term.waitFor("trace-line");
  term.send("v");
  await expect.poll(term.screen).not.toContain("detail");
  expect(term.screen()).toContain("Outputs (1)");
  term.send("n");
  expect(await term.finish(0)).toBe('✔  Label?: pv\n{\n  "value": 42\n}');
});

it("respects an explicit debug threshold in both views", async () => {
  const term = openTerminal(entry, { env: { DEMO_LOG_LEVEL: "debug" } });
  await term.click("▶ ✔ Build");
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
  await term.waitFor("[API › Ship]");
  term.send("\x1b[5~");
  await term.waitFor("[API] → Build");
  term.send("p");
  await term.waitFor("日本語");
  term.send("p");
  await term.waitFor("[API] → Build");
  term.send("\x1b[F");
  await term.waitFor("[API › Ship]");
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
  expect(await term.finish(0)).toBe("[API] connected\n✔  done");
  expect(term.terminal.modes.mouseTrackingMode).toBe("none");
});
