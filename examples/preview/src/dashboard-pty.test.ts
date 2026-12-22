import { expect, it } from "vite-plus/test";
import { key, openTerminal } from "../../../scripts/test-support/terminal.ts";

function dashboard(env: Record<string, string> = {}) {
  return openTerminal(new URL("./preview.ts", import.meta.url), {
    preload: new URL("../../../scripts/test-support/register-source.ts", import.meta.url),
    args: ["dashboard"],
    rows: 60,
    env: { NO_COLOR: "1", ...env },
  });
}

it("expands log properties and child history, then restores the terminal on Ctrl+C", async () => {
  const term = dashboard();
  await term.waitFor("Explore for 15 seconds");
  expect(term.terminal.modes.mouseTrackingMode).not.toBe("none");
  await term.click("Preparing a synthetic aurora");
  await term.waitFor("columns: 64");
  await term.click("node");
  await term.waitFor("Column 54");
  await term.waitFor("Column 62");
  term.send(key.cancel);
  expect(await term.finish(130)).toContain("Preparing a synthetic aurora");
  expect(term.terminal.modes.mouseTrackingMode).toBe("none");
});

it.each([
  { level: "debug", kept: true },
  { level: "info", kept: false },
])("applies the $level threshold to logs kept after cancellation", async ({ level, kept }) => {
  const term = dashboard({ PREVIEW_LOG_LEVEL: level });
  await term.waitFor("Explore for 15 seconds");
  term.send(key.cancel);
  const screen = await term.finish(130);
  expect(screen).toContain("Explore for 15 seconds");
  expect(screen.includes("Sampling grid: 64 columns")).toBe(kept);
});

it("uses the ordinary printer on CI even with all streams on a TTY", async () => {
  const term = dashboard({ CI: "1" });
  const screen = await term.finish(0);
  expect(term.raw()).not.toContain("\x1b[?1000h");
  expect(screen).toContain("Preparing a synthetic aurora");
  expect(screen).toContain("Aurora over the Arctic");
});
