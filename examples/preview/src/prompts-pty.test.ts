import { expect, it } from "vite-plus/test";
import { key, openTerminal } from "../../../scripts/test-support/terminal.ts";

function release() {
  return openTerminal(new URL("./preview.ts", import.meta.url), {
    preload: new URL("../../../scripts/test-support/register-source.ts", import.meta.url),
    args: ["release"],
    env: { NO_COLOR: "1" },
  });
}

it("shows context around waits and prompts and yields to inherited stdio", async () => {
  const term = release();
  await term.waitFor("Release title");
  expect(term.screen()).toContain("Running checks");
  expect(term.screen()).toContain("Collecting changes");
  term.send("Aurora" + key.enter);
  await term.waitFor("Publish the release?");
  term.send("y" + key.enter);
  const screen = await term.finish(0);
  expect(screen).toContain("Published by the child process");
  expect(screen).toContain('"title": "Aurora"');
  expect(term.terminal.modes.mouseTrackingMode).toBe("none");
});

it("filters split mouse reports across the run view, wait and prompts while preserving keys", async () => {
  const term = release();
  await term.waitFor("Running checks");
  term.send("\x1b[<0;");
  await term.waitFor("Preparing release notes");
  term.send("3;7M\x1b[<0;3;7m");
  await term.waitFor("Release title");
  term.send("日\x1b[<64;");
  await term.waitFor("日");
  term.send("3;7M本" + key.enter);
  await term.waitFor("Publish the release?");
  term.send("\x1b[<0;3;7my" + key.enter);
  expect(await term.finish(0)).toContain('"title": "日本"');
  expect(term.terminal.modes.mouseTrackingMode).toBe("none");
});

it("accepts Enter at confirmation and leaves the rendered scene in scrollback", async () => {
  const term = openTerminal(new URL("./preview.ts", import.meta.url), {
    preload: new URL("../../../scripts/test-support/register-source.ts", import.meta.url),
    args: ["render"],
    rows: 36,
    env: { NO_COLOR: "1" },
  });
  await term.waitFor("Color palette");
  term.send(key.down + key.enter);
  await term.waitFor("Location");
  term.send("sap" + key.down + key.enter);
  await term.waitFor("Scene name");
  term.send("Moon" + key.enter);
  await term.waitFor("Render scene?");
  term.send(key.enter);
  const screen = await term.finish(0);
  expect(screen).toContain("Rendered Moon");
  expect(screen).toMatch(/[▓█]/u);
}, 10000);
