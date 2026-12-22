import { defineFeature } from "../feature-command.ts";
import { rootArgsSchema } from "../schema.ts";
import { z } from "zod";
import { setTimeout as delay } from "node:timers/promises";

export const logCommand = defineFeature({
  description: "Emit structured logs with scoped groups and timed steps",
  rootArgs: rootArgsSchema,
  args: z.object({
    delayMs: z.coerce
      .number()
      .int()
      .min(0)
      .default(200)
      .meta({ valueName: "MS", description: "Simulated step duration in milliseconds" }),
    countdown: z.coerce.number().int().min(0).default(10).meta({
      valueName: "SECONDS",
      description: "Final countdown duration in seconds (0 to skip)",
    }),
    fail: z
      .boolean()
      .default(false)
      .meta({ description: "Simulate a failing step inside the log tree" }),
  }),
  async run({ args, rootArgs, logger, signal }) {
    const pause = () => delay(args.delayMs, undefined, { signal });
    const log = logger.with({ profile: rootArgs.profile });
    log.info("Selected profile {profile}", { profile: rootArgs.profile });

    const api = log.group("API");
    await api.step("Build", async () => {
      api.getChild("detail").debug("Verbose mode", { verbose: rootArgs.verbose });
      api.trace("Resolved build target", { target: "esm" });
      await pause();
      api.info("Compiled modules", { count: 12 });
    });

    await api
      .step("Verify", async () => {
        await pause();
        if (args.fail) {
          api.warn("Verification check failed; aborting step");
          throw new Error("Verification failed");
        }
        api.info("All checks passed");
      })
      .catch(() => {
        api.warn("Continued after failed step");
      });

    const deploy = log.group("Deploy");
    await deploy.step("Publish", async () => {
      await pause();
      deploy.info("Uploaded artifacts", { profile: rootArgs.profile });
    });

    if (args.countdown > 0) {
      const verboseCountdown = log.group("Countdown (verbose)");
      const stepCountdown = log.group("Countdown (step)");
      verboseCountdown.info("Press v to toggle verbose countdown logs");
      await Promise.all([
        (async () => {
          for (let remaining = args.countdown; remaining > 0; remaining--) {
            verboseCountdown.debug("Countdown {remaining}s remaining", { remaining });
            await delay(1000, undefined, { signal });
          }
          verboseCountdown.debug("Verbose countdown finished");
        })(),
        (async () => {
          for (let remaining = args.countdown; remaining > 0; remaining--) {
            await stepCountdown.step(`Remaining ${remaining}s`, () =>
              delay(1000, undefined, { signal }),
            );
          }
        })(),
      ]);
    }

    log.success("Summary ready");
  },
});
