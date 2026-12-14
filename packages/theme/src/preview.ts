import { emitKeypressEvents, moveCursor, type Key } from "node:readline";
import { createTheme, hues, ghosttyDark, tangoLight } from "./index.ts";

const backgrounds = [
  ["Ghostty Default Style Dark", ghosttyDark.background],
  ["Builtin Tango Light", tangoLight.background],
  ["Eigengrau", "#16161D"],
  ["Black", "#000000"],
  ["Solarized Dark", "#002b36"],
  ["Solarized Light", "#fdf6e3"],
] as const;
const { stdin, stdout } = process;
let index = 0;
let previousRows = 0;

function rgb(hex: string) {
  return hex
    .slice(1)
    .match(/../gu)!
    .map((pair) => parseInt(pair, 16))
    .join(";");
}

function draw() {
  const [name, background] = backgrounds[index]!;
  const theme = createTheme({ background });
  const width = Math.min(48, stdout.columns || 48);
  const lines: string[] = [];
  function paint(text: string, color: string, fill: string = background) {
    return process.env.NO_COLOR
      ? text
      : `\x1b[48;2;${rgb(fill)}m\x1b[38;2;${rgb(color)}m${text}\x1b[0m`;
  }
  function line(text: string, color = theme.foreground, fill: string = background) {
    lines.push(paint(text.slice(0, width).padEnd(width), color, fill));
  }
  line(`  ${name}   ${background}`);
  const cell = Math.max(1, Math.floor((width - 12) / 3));
  const label = (text: string) => text.padEnd(cell).slice(0, cell);
  line(" ".repeat(12) + ["subtle", "default", "strong"].map(label).join(""), theme.gray);
  for (const hue of hues) {
    const suffix = (hue[0]!.toUpperCase() + hue.slice(1)) as Capitalize<typeof hue>;
    const colors = [theme[`subtle${suffix}`], theme[hue], theme[`strong${suffix}`]];
    if (width < 15) {
      line(hue, theme[hue]);
      continue;
    }
    const samples = colors.map((color) =>
      paint(label(process.env.NO_COLOR ? color : "███████"), color),
    );
    lines.push(
      paint("  " + hue.padEnd(10), theme.foreground) +
        samples.join("") +
        paint(" ".repeat(width - 12 - cell * 3), theme.foreground),
    );
  }
  line("");
  line("  ✓ Sky palette loaded", theme.strongGreen);
  line("  ▾ Running node", theme.strongCyan);
  line("  │  $ node render.mjs", theme.gray);
  line("  │  Blending colors… 60%", theme.logText, theme.surface);
  line("  ╰─╴", theme.gray);
  line("  Selected text", theme.selectionForeground, theme.selectionBackground);
  line("  › Aurora", theme.foreground, theme.elevatedSurface);
  line("  ← → background    q quit", theme.gray);
  if (previousRows) moveCursor(stdout, 0, -previousRows);
  stdout.write(lines.join("\n") + "\n");
  previousRows = lines.length;
}

draw();
if (stdin.isTTY && stdout.isTTY) {
  emitKeypressEvents(stdin);
  stdin.setRawMode(true);
  stdin.on("keypress", (_, key: Key) => {
    if (key.name === "left" || key.name === "right") {
      index = (index + (key.name === "left" ? -1 : 1) + backgrounds.length) % backgrounds.length;
      draw();
    } else if (key.name === "q" || key.name === "escape" || (key.ctrl && key.name === "c")) {
      stdin.setRawMode(false);
      stdin.pause();
    }
  });
}
