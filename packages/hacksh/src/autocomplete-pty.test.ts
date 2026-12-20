import { describe, expect, it } from "vite-plus/test";
import { key, openAutocomplete } from "./test-support/terminal.ts";

const languages = ["TypeScript", "JavaScript", "Rust", "Go", "Python", "Ruby"];
const placeholder = "Type to filter…";

async function expectCandidates(terminal: ReturnType<typeof openAutocomplete>, expected: string[]) {
  const visible = () =>
    terminal
      .lines()
      .map((line) => line.match(/[A-Za-z]+/u)?.[0])
      .filter((word) => word && languages.includes(word));
  await expect.poll(visible, { timeout: 3000 }).toEqual(expected);
}

describe("prompt.autocomplete (real PTY)", () => {
  it("anchors the cursor to the placeholder and committed Japanese text", async () => {
    const terminal = openAutocomplete();
    try {
      const start = await terminal.waitFor(placeholder);
      await expect.poll(terminal.cursor).toEqual(start);
      terminal.send("日本");
      await terminal.waitFor("No matches");
      await expectCandidates(terminal, []);
      expect(terminal.lines().join("\n")).not.toContain(placeholder);
      const input = await terminal.waitFor("日本");
      await expect.poll(terminal.cursor).toEqual({ row: input.row, column: input.column + 4 });
      terminal.send(key.down + key.enter + key.backspace + key.backspace);
      await terminal.waitFor(placeholder);
      await expectCandidates(terminal, languages);
      await expect.poll(terminal.cursor).toEqual(start);
    } finally {
      await terminal.close();
    }
  });

  it("filters in definition order and submits the selected value", async () => {
    const terminal = openAutocomplete();
    try {
      await expectCandidates(terminal, languages);
      terminal.send("SCRIPT" + key.enter + key.down);
      await expectCandidates(terminal, ["TypeScript", "JavaScript"]);
      terminal.send(key.down + key.enter);
      await terminal.expectExit(
        0,
        `
        ✔  Choose a language: JavaScript
        value: "javascript"
      `,
      );
    } finally {
      await terminal.close();
    }
  });

  it("returns to editing with Up or Escape and refines the query while selecting", async () => {
    const terminal = openAutocomplete();
    try {
      await terminal.waitFor(placeholder);
      terminal.send("ru" + key.down);
      await expectCandidates(terminal, ["Rust", "Ruby"]);
      // Enter in editing mode must not submit the first candidate.
      terminal.send(key.up + key.enter + key.down + key.escape);
      terminal.send(key.down + "b");
      await expectCandidates(terminal, ["Ruby"]);
      await terminal.waitFor("rub");
      terminal.send(key.escape);
      await terminal.expectExit(130, "×  Cancelled");
    } finally {
      await terminal.close();
    }
  });

  it("positions the cursor on the next row when full-width input wraps", async () => {
    const width = 20;
    const terminal = openAutocomplete(width);
    try {
      const start = await terminal.waitFor("Type to");
      await expect.poll(terminal.cursor).toEqual(start);
      const cells = width - start.column;
      terminal.send("日".repeat(Math.floor(cells / 2)) + "a".repeat(cells % 2));
      await expect.poll(terminal.cursor).toEqual({ row: start.row + 1, column: 0 });
      terminal.send(key.cancel);
      await terminal.expectExit(130, "×  Cancelled");
    } finally {
      await terminal.close();
    }
  });
});
