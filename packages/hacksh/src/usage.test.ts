import { expect, it } from "vite-plus/test";
import { z } from "zod";
import { defineCommand } from "./command.ts";
import { usageSections } from "@hacksh/printer";
import { summarizeUsage } from "./usage.ts";

it("shows only non-obvious flag defaults and marks enum defaults across command levels", () => {
  const root = defineCommand({
    name: "demo",
    args: z.object({ profile: z.enum(["dev", "prod"]).default("dev") }),
    subCommands: {
      render: defineCommand({
        args: z.object({
          overwrite: z.boolean().default(true),
          verbose: z.boolean().default(false),
        }),
        run() {},
      }),
    },
  });
  const summary = summarizeUsage(root, { commandPath: ["render"] });
  const rows = usageSections(summary, true).flatMap((section) => section.rows);
  expect(rows.find((row) => row.label.includes("overwrite"))).toMatchObject({
    choices: ["true", "false"],
    selected: "true",
    notes: [],
  });
  expect(rows.find((row) => row.label.includes("verbose"))).toMatchObject({
    choices: undefined,
    selected: undefined,
    notes: [],
  });
  expect(rows.find((row) => row.label.includes("profile"))).toMatchObject({
    choices: ["dev", "prod"],
    selected: "dev",
    env: "DEMO_PROFILE",
    notes: [],
  });
});
