import { defineFeature } from "../feature-command.ts";
import { rootArgsSchema } from "../schema.ts";
import { z } from "zod";

export const outputCommand = defineFeature({
  description: "Write text or JSON to stdout",
  rootArgs: rootArgsSchema,
  args: z.object({
    format: z
      .enum(["text", "json"])
      .default("text")
      .meta({ alias: "f", valueName: "FORMAT", description: "Output format" }),
  }),
  run({ args, rootArgs, output }) {
    if (args.format === "json") output.json({ profile: rootArgs.profile });
    else output.println(`profile=${rootArgs.profile}`);
  },
});
