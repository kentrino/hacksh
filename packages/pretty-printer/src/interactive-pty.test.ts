import { expect, it } from "vite-plus/test";
import { openTerminal } from "../../../scripts/test-support/terminal.ts";

const result = 'first result\n{\n  "value": 42\n}';

async function run(state: string, initial = "") {
  const term = openTerminal(new URL("./interactive-fixture.ts", import.meta.url), {
    args: [state],
    cols: 36,
    rows: 12,
    initial,
  });
  if (state !== "exit") {
    await term.waitFor("ready log");
    term.send("n");
  }
  const screen = await term.finish(0);
  const raw = term.raw();
  expect(raw).toContain("\x1b[?1000h");
  for (const sequence of ["?1049h", "?1049l", "2J", "3J"])
    expect(raw).not.toContain("\x1b[" + sequence);
  expect(term.terminal.modes.mouseTrackingMode).toBe("none");
  return { screen, raw };
}

it("restores previous commands and writes only captured output on success", async () => {
  const { screen, raw } = await run("success", "previous command\r\n$ hacksh\r\n");
  expect(screen).toBe("previous command\n$ hacksh\n" + result);
  expect(raw).toContain("ready log");
  expect(raw).not.toContain("debug log");
});

it("keeps logs and captured output after a failure", async () => {
  const { screen } = await run("failure");
  expect(screen).toContain("debug log");
  expect(screen).toContain("ready log");
  expect(screen).toContain(result);
});

it("restores the terminal and replays output on process.exit", async () => {
  expect((await run("exit")).screen).toBe(result);
});

it("preserves raw diagnostics exactly once across live view teardown", async () => {
  const { screen, raw } = await run("raw");
  expect(raw.match(/exact diagnostic/g)).toHaveLength(1);
  expect(screen).toBe("exact diagnostic\n" + result);
});

it("shows a structured log heading above a prompt and erases it on submission", async () => {
  const term = openTerminal(new URL("./prompt-fixture.ts", import.meta.url), {
    cols: 36,
    rows: 10,
  });
  await term.waitFor("Ready?");
  expect(term.screen()).toContain("Settings");
  expect(term.screen()).not.toMatch(/Moon|Jade|[{}]/u);
  term.send("\r");
  const screen = await term.finish(0);
  expect(screen).not.toContain("Settings");
  expect(screen).toContain("Ready?");
});
