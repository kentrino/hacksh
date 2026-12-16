import { defineCommand, runMain } from "../index.ts";

function advance() {
  return new Promise<void>((resolve) => {
    function listen(data: Buffer) {
      if (!data.toString().includes("n")) return;
      process.stdin.off("data", listen);
      resolve();
    }
    process.stdin.on("data", listen);
  });
}

await runMain(
  defineCommand({
    name: "demo",
    async run({ logger, output, prompt }) {
      const api = logger.group("API");
      await api.step("Build", () => {
        api.info("compiled");
        api.debug("detail");
        api.trace("trace-line");
      });
      await api
        .step("Ship", async () => {
          api.info("日本語の長いメッセージ tail");
          output.json({ value: 42 });
          await advance();
          if (process.env.ASK) api.info("answer=" + (await prompt.text({ message: "Label?" })));
          throw new Error("broken");
        })
        .catch(() => api.info("caught"));
      await advance();
    },
  }),
);
