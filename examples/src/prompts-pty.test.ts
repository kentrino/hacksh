import { expect, it } from "vite-plus/test";
import { key, openTerminal } from "../../scripts/test-support/terminal.ts";

function autocomplete(cols = 80, ascii = false) {
  return openTerminal(new URL("./prompts-cli.ts", import.meta.url), {
    preload: new URL("./register-source.ts", import.meta.url),
    args: [...(ascii ? ["--ascii=1"] : []), "autocomplete"],
    cols,
    env: { NO_COLOR: "1" },
  });
}

it("edits Japanese input and submits a runtime through the live printer", async () => {
  const term = autocomplete();
  const start = await term.waitFor("Type to filter...");
  await expect.poll(term.cursor).toEqual(start);
  expect(term.screen()).toContain("› Type to filter...");
  term.send("日本");
  await term.waitFor("No matches");
  const input = await term.waitFor("日本");
  expect(term.screen()).not.toContain("Type to filter...");
  await expect.poll(term.cursor).toEqual({ row: input.row, column: input.column + 4 });
  term.send(key.backspace.repeat(2));
  await term.waitFor("Type to filter...");
  await expect.poll(term.cursor).toEqual(start);
  term.send("VIT" + key.down + key.enter);
  const result = await term.finish(0);
  expect(result).toContain("✔  Choose a runtime: Vite");
  expect(result).toContain('"framework": "vite"');
  expect(result).not.toContain("Type to filter...");
});

it("wraps a full-width query at the terminal margin and cancels", async () => {
  const width = 20;
  const term = autocomplete(width);
  const start = await term.waitFor("Type to");
  await expect.poll(term.cursor).toEqual(start);
  const cells = width - start.column;
  term.send("日".repeat(Math.floor(cells / 2)) + "a".repeat(cells % 2));
  await expect.poll(term.cursor).toEqual({ row: start.row + 1, column: 0 });
  term.send(key.escape);
  await term.finish(130);
});

it("uses the selected ASCII printer for prompts and output", async () => {
  const term = autocomplete(80, true);
  await term.waitFor("Type to filter...");
  term.send("den" + key.down + key.enter);
  const result = await term.finish(0);
  expect(result).toContain("+  Choose a runtime: Deno");
  expect(result).toContain('"framework": "deno"');
});

function release() {
  return openTerminal(new URL("./prompts-cli.ts", import.meta.url), {
    preload: new URL("./register-source.ts", import.meta.url),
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
