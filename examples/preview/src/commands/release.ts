import { defineCommand } from "hacksh";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";

export const release = defineCommand({
  description: "Run checks and simulate publishing a preview release",
  autoPrompt: false,
  args: z.object({
    durationMs: z.coerce
      .number()
      .int()
      .min(0)
      .default(250)
      .meta({ valueName: "MS", description: "Simulated duration of each step" }),
  }),
  async run({ args, exec, logger, prompt, wait, signal, output }) {
    logger.info("Running checks");
    await exec(process.execPath, ["-e", `setTimeout(() => {}, ${args.durationMs})`], {
      display: false,
    });
    await wait(
      async () => {
        logger.info("Collecting changes");
        await delay(args.durationMs, undefined, { signal });
      },
      { message: "Preparing release notes" },
    );
    const title = await prompt.text({ message: "Release title" });
    const confirmed = await prompt.confirm({ message: "Publish the release?" });
    if (!confirmed) return 1;
    await exec(process.execPath, ["-e", "console.log('Published by the child process')"], {
      stdout: "inherit",
    });
    output.json({ title });
  },
});
