import { expect, it } from "vite-plus/test";
import { key, openTerminal } from "../../../scripts/test-support/terminal.ts";

function autocomplete(cols = 80, ascii = false) {
  return openTerminal(new URL("./features.ts", import.meta.url), {
    preload: new URL("../../../scripts/test-support/register-source.ts", import.meta.url),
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
