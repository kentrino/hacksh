import { z } from "zod";
export const rootArgsSchema = z.object({
  ascii: z
    .boolean()
    .default(false)
    .meta({ description: "Render prompts and spinners with ASCII symbols" }),
  events: z.boolean().default(false).meta({
    description: "Use a custom Printer + eventStream that writes PrintEvent JSON lines",
  }),

  profile: z
    .enum(["dev", "staging", "prod"])
    .default("dev")
    .meta({ alias: "P", valueName: "PROFILE", description: "Target profile" }),
  dryRun: z.boolean().default(false).meta({ alias: "n", description: "Skip side effects in exec" }),
  verbose: z
    .boolean()
    .default(false)
    .meta({
      alias: ["v", "V"],
      env: false,
      config: false,
      description: "Enable verbose mode (replaces -v version shorthand)",
    }),
});
