import { aurora } from "../aurora.ts";
import { setTimeout as delay } from "node:timers/promises";
import { defineCommand } from "hacksh";

const title = "Aurora over the Arctic";

export const dashboard = defineCommand({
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
