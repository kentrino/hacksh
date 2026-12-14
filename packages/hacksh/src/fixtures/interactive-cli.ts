import { setTimeout } from "node:timers/promises";
import { defineCommand, HackshError, runMain } from "../index.ts";

await runMain(
  defineCommand({
    name: "interactive",
    async run({ logger, output, signal, prompt, wait, exec }) {
      logger.trace("trace log");
      logger.debug("debug log");
      if (process.env.CHILD_VIEW) {
        logger.info("Scene", { palette: "indigo" });
        await exec(
          process.execPath,
          ["-e", "console.log('first-frame'); console.log('last-frame')"],
          { stdout: "print" },
        );
        logger.info("child finished");
        await new Promise<void>((resolve) =>
          signal.addEventListener("abort", () => resolve(), { once: true }),
        );
        return;
      }
      if (process.env.HISTORY) {
        for (let i = 0; i < 2000; i++) logger.info("history " + i);
        await exec(process.execPath, ["-e", "console.log('日本語'.repeat(10))"], {
          stdout: "print",
          display: false,
        });
      }
      logger.info("ready log");
      output.print("first ");
      output.println("result");
      const payload = { value: 42 };
      output.json(payload);
      payload.value = 0;
      if (process.env.EARLY_EXIT) process.exit(0);
      if (process.env.MOUSE) {
        await setTimeout(200);
        await wait(() => setTimeout(150), { message: "loading" });
        const name = await prompt.text({ message: "Name?" });
        await prompt.confirm({ message: "Proceed?" });
        output.println("Answer=" + name);
      }
      if (process.env.PROMPT) {
        await wait(() => logger.info("during wait"), { message: "loading" });
        await prompt.confirm({ message: "Continue?" });
        await exec(process.execPath, ["-e", "console.log('inherited output')"], {
          stdout: "inherit",
          display: false,
        });
      }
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

if (process.stdin.isRaw) throw new Error("stdin left raw");
