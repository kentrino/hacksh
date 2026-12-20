import { createTheme } from "@hacksh/theme";
import { key, openTerminal } from "../../../scripts/test-support/terminal.ts";
import { expect, it } from "vite-plus/test";

const theme = createTheme();
const rgb = (token: keyof typeof theme) => Number.parseInt(theme[token].slice(1), 16);

function openView(state: string, cols = 72, rows = 24) {
  const view = openTerminal(new URL("./run-view-fixture.ts", import.meta.url), {
    args: [state],
    cols,
    rows,
    env: { TERM: "xterm-256color", COLORTERM: "truecolor" },
  });
  const { terminal, screen } = view;
  function foreground(label: string, token: string) {
    const lines = screen().split("\n");
    const index = lines.findIndex((line) => line.includes(label));
    const column = lines[index]!.indexOf(token);
    return terminal.buffer.active.getLine(index)?.getCell(column)?.getFgColor();
  }
  return { ...view, cols, foreground };
}

it("colors nested fields and rails as branches open and close", async () => {
  const { screen, waitFor, click, foreground } = openView("fields");
  await waitFor("▾ Loaded scene settings {5}");
  expect(foreground("Loaded scene settings", "{5}")).toBe(rgb("gray"));
  await click("▾ Loaded scene settings");
  await waitFor("▸ Loaded scene settings {5}");
  expect(foreground("Loaded scene settings", "{5}")).toBe(rgb("blue"));
  await click("▸ Loaded scene settings");
  await waitFor("▾ Loaded scene settings {5}");
  expect(foreground("scene:", "│")).toBe(rgb("gray"));
  expect(foreground("╰─╴", "╰")).toBe(rgb("gray"));
  expect(foreground("╰─╴", "─")).toBe(rgb("railFade"));
  expect(foreground("╰─╴", "╴")).toBe(rgb("subtleGray"));
  expect(screen()).not.toContain("Color palette");
  expect(foreground("scene:", "{3}")).toBe(rgb("blue"));
  expect(foreground("layers:", "[2]")).toBe(rgb("magenta"));
  expect(foreground("animated:", "true")).toBe(rgb("red"));
  expect(foreground("seed:", "42")).toBe(rgb("yellow"));
  expect(foreground("outputFile:", "null")).toBe(rgb("gray"));
  await click("▸ scene:");
  await waitFor("name: Aurora");
  expect(foreground("canvas:", "╰")).toBe(rgb("subtleGray"));
  expect(foreground("scene:", "{3}")).toBe(rgb("gray"));
  expect(foreground("scene:", "scene")).toBe(rgb("strongGray"));
  expect(foreground("name:", "Aurora")).toBe(rgb("green"));
  await click("▸ canvas:");
  await waitFor("width: 960");
  await click("▸ layers:");
  await waitFor("▾ layers:");
  expect(foreground("layers:", "[2]")).toBe(rgb("gray"));
  await click("▸ [0]:");
  await waitFor("palette: Jade & indigo");
});

it.each(["text", "placeholder"])("fills the editing row for %s", async (state) => {
  const { terminal, cols, waitFor, foreground } = openView(state);
  function checkField(label: string) {
    const buffer = terminal.buffer.active;
    const index = Array.from({ length: buffer.length }, (_, i) => i).find((i) =>
      buffer.getLine(i)?.translateToString(true).includes(label),
    );
    const line = buffer.getLine(index!);
    expect(line?.getCell(0)?.getChars()).toBe("│");
    for (const column of [0, 1]) expect(line?.getCell(column)?.isBgDefault()).toBeTruthy();
    expect(line?.getCell(2)?.getChars()).toBe("›");
    expect(line?.getCell(2)?.getBgColor()).toBe(rgb("elevatedSurface"));
    expect(line?.getCell(cols - 1)?.getBgColor()).toBe(rgb("elevatedSurface"));
    expect(
      buffer
        .getLine(index! + 1)
        ?.getCell(cols - 1)
        ?.isBgDefault(),
    ).toBeTruthy();
  }

  await waitFor("❯ Sapporo");
  checkField(state === "text" ? "› 夜空" : "Search cities or countries");
  expect(foreground("❯ Sapporo", "❯")).toBe(rgb("strongGreen"));
  expect(foreground("✓ Color palette", "✓")).toBe(rgb("strongGreen"));
  expect(foreground("✓ Color palette", "Color")).toBe(rgb("strongGray"));
});

it("highlights the selected confirmation key", async () => {
  const { waitFor, foreground } = openView("confirm");

  await waitFor("❯ (N)o");
  expect(foreground("(Y)es", "Y")).toBe(rgb("gray"));
  expect(foreground("(Y)es", "N")).toBe(rgb("strongGreen"));
});

it("opens and closes both sections with mouse and keyboard", async () => {
  const view = openView("sections", 36, 12);
  await view.waitFor('"value": 42');
  await view.click("Verbose");
  await view.waitFor("debug log");
  await view.click("Outputs");
  await expect.poll(view.screen).not.toContain('"value": 42');
  view.send("v");
  await expect.poll(view.screen).not.toContain("debug log");
  view.send("o");
  await view.waitFor('"value": 42');
});

it("rewraps wide text on resize and pages into older logs", async () => {
  const view = openView("history", 72, 12);
  await view.waitFor("日本語".repeat(10));
  await view.waitFor("ready log");
  view.resize(30, 12);
  await expect
    .poll(() => view.lines().flatMap((line) => line.match(/[日本語]+/gu) ?? []))
    .toSatisfy((parts: string[]) => parts.length >= 2 && parts.join("") === "日本語".repeat(10));
  view.send(key.pageUp);
  await expect.poll(view.screen).toMatch(/history 19\d\d/u);
  await expect.poll(view.screen).not.toContain("ready log");
});
