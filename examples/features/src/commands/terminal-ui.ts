import { pretty } from "hacksh/ui";
import { stat } from "node:fs/promises";
import { z } from "zod";
import { defineFeature } from "../feature-command.ts";

export const terminalUi = defineFeature({
  description: "Inspect a file with a standalone UI task and print its size as JSON",
  args: z.object({
    positionals: z.tuple([z.string().optional().meta({ title: "PATH" })]),
  }),
  async run({ args }) {
    const path = args.positionals[0] ?? "package.json";
    const ui = pretty({ category: ["inspect"] });
    try {
      const task = ui.task("Inspect", { details: { path } });
      try {
        const { size } = await stat(path);
        task.success();
        ui.output.json({ path, size });
      } catch (error) {
        task.fail(error instanceof Error ? error.message : String(error));
        return 1;
      }
    } finally {
      await ui.flush();
    }
  },
});
