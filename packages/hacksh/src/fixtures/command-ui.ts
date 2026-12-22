import { defineCommand, runMain } from "../index.ts";
import { plain, pretty } from "../ui.ts";

await runMain(
  defineCommand({
    name: "demo",
    async run({ logger, output, prompt, wait }) {
      logger.group("API").info("connected");
      const name = await prompt.text({ message: "Name?" });
      await wait(() => name, { message: "Saving" });
      output.println("saved " + name);
    },
  }),
  { ui: process.env.PLAIN ? plain() : pretty(), argv: [] },
);
