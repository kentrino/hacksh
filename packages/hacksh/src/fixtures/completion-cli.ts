import { writeFileSync } from "node:fs";
import { z } from "zod";
import { defineCommand, runMain } from "../index.ts";

const cliName = process.env.COMPLETION_FIXTURE_NAME ?? "comp-demo";
const extraSubcommand = process.env.COMPLETION_FIXTURE_EXTRA_CMD;
const runMarkerFile = process.env.COMPLETION_FIXTURE_RUN_MARKER;

function markRun(): number {
  if (runMarkerFile) writeFileSync(runMarkerFile, "ran", "utf8");
  return 0;
}

const subCommands: Record<string, ReturnType<typeof defineCommand>> = {
  deploy: defineCommand({
    alias: ["d", "dep"],
    args: z.object({
      env: z.enum(["dev", "staging", "prod"]),
      tag: z
        .array(z.enum(["alpha", "beta", "gamma"]))
        .optional()
        .meta({ alias: "t" }),
      label: z.enum(["hello world", "a*b", "x'y", "$HOME", "$(echo pwned)"]).optional(),
    }),
    subCommands: {
      rollback: defineCommand({
        args: z.object({
          target: z.enum(["prev", "initial"]).optional(),
        }),
        run: markRun,
      }),
      "hidden-child": defineCommand({
        hidden: true,
        run: markRun,
      }),
    },
    run: markRun,
  }),
  secret: defineCommand({
    hidden: true,
    run: markRun,
  }),
};

if (extraSubcommand) {
  subCommands[extraSubcommand] = defineCommand({ run: markRun });
}

const root = defineCommand({
  name: cliName,
  version: "1.0.0",
  completion: true,
  args: z.object({
    verbose: z.boolean().optional().meta({ alias: "v" }),
    profile: z.enum(["default", "ci"]).optional().meta({ alias: "p" }),
  }),
  subCommands,
});

await runMain(root);
