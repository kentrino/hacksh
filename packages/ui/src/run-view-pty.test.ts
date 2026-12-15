import { createTheme } from "@hacksh/theme";
import { fileURLToPath } from "node:url";
import { spawn } from "node-pty";
import xterm from "@xterm/headless";
import { expect, it } from "vite-plus/test";

const theme = createTheme();
const rgb = (token: keyof typeof theme) => Number.parseInt(theme[token].slice(1), 16);

function openView(state: string) {
  const cols = 72,
    rows = 24;
  const terminal = new xterm.Terminal({ cols, rows, allowProposedApi: true });
  const child = spawn(
    process.execPath,
    [fileURLToPath(new URL("./run-view-fixture.ts", import.meta.url)), state],
    {
      cols,
      rows,
      env: { PATH: process.env.PATH, TERM: "xterm-256color", COLORTERM: "truecolor" },
    },
  );
  const output = child.onData((data) => terminal.write(data));
  const response = terminal.onData((data) => child.write(data));
  function screen() {
    const buffer = terminal.buffer.active;
    return Array.from({ length: buffer.length }, (_, i) =>
      buffer.getLine(i)?.translateToString(true),
    )
      .join("\n")
      .trimEnd();
  }
  const waitFor = (text: string) => expect.poll(screen, { timeout: 6500 }).toContain(text);
  function close() {
    output.dispose();
    response.dispose();
    terminal.dispose();
    child.kill();
  }
  function foreground(label: string, token: string) {
    const lines = screen().split("\n");
    const index = lines.findIndex((line) => line.includes(label));
    const column = lines[index]!.indexOf(token);
    return terminal.buffer.active.getLine(index)?.getCell(column)?.getFgColor();
  }
  return { child, screen, terminal, cols, waitFor, close, foreground };
}

it("colors nested fields and rails as branches open and close", async () => {
  const { child, screen, terminal, waitFor, close, foreground } = openView("fields");
  async function click(label: string) {
    await waitFor(label);
    const buffer = terminal.buffer.active;
    const row =
      screen()
        .split("\n")
        .findIndex((line) => line.includes(label)) +
      1 -
      buffer.baseY;
    child.write(`\x1b[<0;3;${row}M\x1b[<0;3;${row}m`);
  }
  try {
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
  } finally {
    close();
  }
});

it.each(["text", "placeholder"])("fills the editing row for %s", async (state) => {
  const { terminal, cols, waitFor, close, foreground } = openView(state);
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

  try {
    await waitFor("❯ Sapporo");
    checkField(state === "text" ? "› 夜空" : "Search cities or countries");
    expect(foreground("❯ Sapporo", "❯")).toBe(rgb("strongGreen"));
    expect(foreground("✓ Color palette", "✓")).toBe(rgb("strongGreen"));
    expect(foreground("✓ Color palette", "Color")).toBe(rgb("strongGray"));
  } finally {
    close();
  }
});

it("highlights the selected confirmation key", async () => {
  const { waitFor, close, foreground } = openView("confirm");
  try {
    await waitFor("❯ (N)o");
    expect(foreground("(Y)es", "Y")).toBe(rgb("gray"));
    expect(foreground("(Y)es", "N")).toBe(rgb("strongGreen"));
  } finally {
    close();
  }
});
