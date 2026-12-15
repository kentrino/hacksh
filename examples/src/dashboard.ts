import { setTimeout as delay } from "node:timers/promises";
import { defineCommand, runMain } from "hacksh";

const title = "Aurora over the Arctic";
const shades = " .░▒▓█";
const violet = [0, 54, 91, 129, 171, 213];
const cyan = [0, 24, 31, 38, 45, 87];
const green = [0, 22, 28, 35, 42, 120];

function aurora(edges: readonly number[], color: boolean): string {
  return Array.from({ length: 15 }, (_, y) => {
    let row = "";
    let previous = 0;
    for (let x = 0; x < 64; x++) {
      const edge = edges[Math.floor(x / 2)]!;
      const distance = edge - y;
      const envelope = Math.sin((Math.PI * x) / 63);
      const rays = 0.65 + 0.35 * Math.cos(x * 0.9 + Math.sin(x / 4));
      const glow = envelope * rays * Math.exp(-Math.abs(distance) / (distance > 0 ? 4 : 1.5));
      const level = Math.round(5 * glow);
      const palette = distance > 3 ? violet : x < 29 ? cyan : green;
      const star = level === 0 && (17 * x * y + 137 * x + 113 * y) % 107 === 3;
      const ink = star ? 153 : palette[level]!;
      if (color && ink !== previous) row += ink ? `\x1b[38;5;${ink}m` : "\x1b[39m";
      row += star ? "·" : shades.charAt(level);
      previous = ink;
    }
    return row.trimEnd() + (color && previous ? "\x1b[39m" : "");
  }).join("\n");
}

const dashboard = defineCommand({
  name: "dashboard",
  description: "Explore the hacksh dashboard while a local aurora is rendered",
  async run({ exec, logger, output, signal, wait }) {
    const interactive =
      process.stdin.isTTY && process.stdout.isTTY && process.stderr.isTTY && !process.env.CI;
    const color = interactive && !process.env.NO_COLOR && process.stdout.hasColors(256);

    logger.info("Preparing a synthetic aurora", { columns: 64, rows: 15 });
    await wait(() => delay(interactive ? 800 : 0, undefined, { signal }), {
      message: "Preparing the sampling grid",
    });

    logger.info("Sampling the light curtain in a Node.js child process");
    const samples = await exec(
      process.execPath,
      [
        "-e",
        `
      for (let x = 0; x < 64; x += 2) {
        const edge = 8 + 2 * Math.sin(x / 6) + 2 * Math.sin(x / 13);
        console.log("Column " + String(x).padStart(2, "0") + ": curtain edge " + edge.toFixed(2));
      }
    `,
      ],
      { stdout: "print" },
    );
    const edges = samples.stdout
      .trimEnd()
      .split("\n")
      .map((line) => Number(line.split(" ").at(-1)));
    logger.debug("Sampling grid: 64 columns × 15 rows");
    logger.debug("The upper curtain fades through violet");
    logger.debug("Cyan and green trace the lower edge");

    output.println(title);
    output.println(aurora(edges, color));

    if (interactive) {
      logger.info("Explore for 15 seconds: v / o toggle panels, Tab selects, Page Up scrolls");
      await delay(15_000, undefined, { signal });
    }
  },
});

await runMain(dashboard);
