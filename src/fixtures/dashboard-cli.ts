import { setTimeout } from "node:timers/promises";
import { defineCommand, HackshError, runMain } from "../index.ts";

await runMain(
  defineCommand({
    name: "dashboard",
    async run({ logger, output, signal }) {
      logger.trace("trace log");
      logger.debug("debug log");
      logger.info("ready log");
      output.print("first ");
      output.println("result");
      const payload = { value: 42 };
      output.json(payload);
      payload.value = 0;
      if (process.env.INTERRUPT) {
        await new Promise<void>((resolve) =>
          signal.addEventListener("abort", () => resolve(), { once: true }),
        );
      } else {
        await setTimeout(100);
      }
      if (process.env.FAIL_COMMAND) throw new HackshError("command failed");
    },
  }),
);
