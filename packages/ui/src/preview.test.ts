import { createTheme } from "@hacksh/theme";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { spawn } from "node-pty";
import xterm from "@xterm/headless";
import { expect, it } from "vite-plus/test";

const theme = createTheme();
const rgb = (token: keyof typeof theme) => Number.parseInt(theme[token].slice(1), 16);

function openPreview() {
  const cols = 72,
    rows = 24;
  const terminal = new xterm.Terminal({ cols, rows, allowProposedApi: true });
  const child = spawn(process.execPath, [fileURLToPath(new URL("./preview.ts", import.meta.url))], {
    cols,
    rows,
    env: { PATH: process.env.PATH, TERM: "xterm-256color", COLORTERM: "truecolor" },
  });
  const exit = new Promise<number>((resolve) => child.onExit((e) => resolve(e.exitCode)));
  terminal.write("earlier command\r\n$ preview\r\n");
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
  return { child, screen, terminal, cols, waitFor, exit, close };
}

it("keeps failure diagnostics available until explicit exit and restores shell history", async () => {
  const { child, screen, waitFor, exit, close } = openPreview();
  try {
    await waitFor("f preview failure");
    child.write("f");
    await waitFor("× node");
    await waitFor("Render failed: invalid ribbon geometry");
    await waitFor("Enter / q finish");
    expect(screen()).toContain("$ node src/preview-render.ts --fail");
    child.write("v");
    await waitFor("▸ Verbose");
    await delay(50);
    child.write("\r");
    expect(await exit).toBe(1);
    await expect
      .poll(screen)
      .toMatch(
        /^earlier command\n\$ preview\n× node src\/preview-render.ts --fail\nSampling sky.*Render failed: invalid ribbon geometry$/su,
      );
    expect(screen()).not.toContain("Verbose");
  } finally {
    close();
  }
}, 15000);

it("previews a full run inline and leaves only its results after the shell history", async () => {
  const { child, screen, terminal, cols, waitFor, exit, close } = openPreview();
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
  function foreground(label: string, token: string) {
    const lines = screen().split("\n");
    const index = lines.findIndex((line) => line.includes(label));
    const column = lines[index]!.indexOf(token);
    return terminal.buffer.active.getLine(index)?.getCell(column)?.getFgColor();
  }
  function expectCursor(column: number, row: number) {
    const buffer = terminal.buffer.active;
    return expect
      .poll(() => [buffer.cursorX, buffer.cursorY + buffer.baseY])
      .toEqual([column, row]);
  }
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
    child.write("\r");
    await waitFor("Color palette");
    expect(screen().split("\n")).toContain("▸ Color palette");
    expect(foreground("❯ Jade", "│")).toBe(rgb("gray"));
    expect(foreground("❯ Jade", "❯")).toBe(rgb("strongGreen"));
    child.write("\x1b[B");
    await waitFor("❯ Rose & amber");
    child.write("\r");
    await waitFor("Location");
    expect(screen().split("\n")).toContain("▸ Location");
    expect(foreground("✓ Color palette", "✓")).toBe(rgb("strongGreen"));
    expect(foreground("✓ Color palette", "Color")).toBe(rgb("strongGray"));
    checkField("Search cities or countries");
    await expectCursor(4, 4);
    child.write("日本");
    await expectCursor(8, 4);
    child.write("\x7f\x7f");
    await expectCursor(4, 4);
    child.write("japan");
    await waitFor("❯ Sapporo, Japan");
    child.write("\r");
    await waitFor("Scene name");
    checkField("› Aurora");
    await expectCursor(4, 5);
    child.write("夜空");
    await waitFor("› 夜空");
    checkField("› 夜空");
    await expectCursor(8, 5);
    child.write("日".repeat(32));
    await expectCursor(0, 6);
    child.write("\x7f".repeat(32));
    await expectCursor(8, 5);
    child.write("\r");
    await waitFor("❯ (N)o");
    expect(foreground("(Y)es", "Y")).toBe(rgb("gray"));
    expect(foreground("(Y)es", "N")).toBe(rgb("strongGreen"));
    child.write("\x1b[D");
    await waitFor("❯ (Y)es");
    expect(foreground("(Y)es", "Y")).toBe(rgb("strongGreen"));
    expect(foreground("(Y)es", "N")).toBe(rgb("gray"));
    child.write("y");
    await waitFor("Loading sky palette…");
    expect(screen()).not.toContain("Running node");
    const statusRow = screen()
      .split("\n")
      .findIndex((line) => line.includes("Loading sky palette"));
    await waitFor("Blending colors… 60%");
    expect(screen().split("\n")[statusRow]).toContain("Blending colors… 60%");
    expect(screen()).not.toContain("Loading sky palette");
    await waitFor("Running node");
    expect(screen()).toContain("✓ Sky palette loaded");
    await waitFor("Verbose (4)");
    await waitFor("Outputs (2)");
    expect(screen().split("\n")).toContain("✓ node");
    // Stay interactive past the old three-second auto-exit deadline.
    await delay(3200);
    child.write("o");
    await waitFor("▸ Outputs (2)");
    child.write("q");
    expect(await exit).toBe(0);
    await expect
      .poll(screen)
      .toBe("earlier command\n$ preview\n夜空 · Sapporo, Japan\n▁▂▄▆█▆▃▂▃▅▇▅▂▁  Rose & amber");
  } finally {
    close();
  }
}, 25000);
