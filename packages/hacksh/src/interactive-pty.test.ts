import { expect, it } from "vite-plus/test";
import { key, openTerminal } from "../../../scripts/test-support/terminal.ts";

const result = 'first result\n{\n  "value": 42\n}';
const previous = "previous command\r\n$ hacksh\r\n";

function openCli(env: Record<string, string> = {}, initial = "") {
  const term = openTerminal(new URL("./fixtures/interactive-cli.ts", import.meta.url), {
    cols: 36,
    rows: 12,
    env: { NO_COLOR: "1", ...env },
    initial,
  });
  return {
    ...term,
    async finish(code: number) {
      const screen = await term.finish(code);
      const raw = term.raw();
      for (const sequence of ["?1049h", "?1049l", "2J", "3J"])
        expect(raw).not.toContain("\x1b[" + sequence);
      expect(term.terminal.modes.mouseTrackingMode).toBe("none");
      return screen;
    },
  };
}

it("restores previous commands and writes only captured output on success", async () => {
  const cli = openCli({}, previous);
  expect(await cli.finish(0)).toBe("previous command\n$ hacksh\n" + result);
  expect(cli.raw()).toContain("ready log");
  expect(cli.raw()).not.toContain("debug log");
});

it("keeps diagnostics and logs at the explicit threshold after a failure", async () => {
  const screen = await openCli({ FAIL_COMMAND: "1", INTERACTIVE_LOG_LEVEL: "debug" }).finish(1);
  expect(screen).toContain("debug log");
  expect(screen).not.toContain("trace log");
  expect(screen).toContain("ready log");
  expect(screen).toContain("command failed");
  expect(screen).toContain(result);
});

it("restores the screen on Ctrl+C", async () => {
  const cli = openCli({ INTERRUPT: "1" });
  await cli.waitFor("ready log");
  expect(cli.terminal.modes.mouseTrackingMode).not.toBe("none");
  cli.send(key.cancel);
  expect(await cli.finish(130)).toContain("ready log");
});

it("retains the ordinary printer on CI even with all streams on a TTY", async () => {
  const cli = openCli({ CI: "1" });
  const screen = await cli.finish(0);
  expect(cli.raw()).not.toContain("\x1b[?1000h");
  expect(screen).toContain("ready log");
  expect(screen).toContain(result);
});

it("restores the terminal and replays output on process.exit", async () => {
  expect(await openCli({ EARLY_EXIT: "1" }).finish(0)).toBe(result);
});

it("shows context around waits and prompts and yields to inherited stdio", async () => {
  const cli = openCli({ PROMPT: "1" });
  await cli.waitFor("Continue?");
  expect(cli.screen()).toContain("ready log");
  expect(cli.screen()).toContain("during wait");
  cli.send("y" + key.enter);
  const screen = await cli.finish(0);
  expect(screen).toContain("inherited output");
  expect(screen).toContain(result);
});

it("filters split mouse reports across the run view, wait and prompt reads while preserving keys", async () => {
  const cli = openCli({ MOUSE: "1" });
  await cli.waitFor("ready log");
  cli.send("\x1b[<0;");
  await cli.waitFor("loading");
  cli.send("3;7M\x1b[<0;3;7m");
  await cli.waitFor("Name?");
  cli.send("日\x1b[<64;");
  await cli.waitFor("日");
  cli.send("3;7M本" + key.enter);
  await cli.waitFor("Proceed?");
  cli.send("\x1b[<0;3;7my" + key.enter);
  expect(await cli.finish(0)).toContain("Answer=日本");
});

it("still cancels an interactive prompt on Escape", async () => {
  const cli = openCli({ PROMPT: "1" });
  await cli.waitFor("Continue?");
  cli.send(key.escape);
  await cli.finish(130);
});

it("routes info properties and completed child history to the live view", async () => {
  const cli = openCli({ CHILD_VIEW: "1" });
  await cli.waitFor("child finished");
  await cli.click("Scene");
  await cli.waitFor("indigo");
  await cli.click("node");
  await cli.waitFor("first-frame");
  await cli.waitFor("last-frame");
  cli.send(key.cancel);
  await cli.finish(130);
});
