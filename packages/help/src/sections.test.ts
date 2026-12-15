import { expect, it } from "vite-plus/test";
import { z } from "zod";
import { usageSections, summarizeUsage } from "./index.ts";

it("shows only non-obvious flag defaults and marks enum defaults across command levels", () => {
  const root = {
    name: "demo",
    args: z.object({ profile: z.enum(["dev", "prod"]).default("dev") }),
    subCommands: {
      render: {
        args: z.object({
          overwrite: z.boolean().default(true),
          verbose: z.boolean().default(false),
        }),
        run() {},
      },
    },
  };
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

it("keeps environment hints out of compact names and hides secret defaults in both modes", () => {
  const summary = summarizeUsage({
    name: "tool",
    args: z.object({
      token: z.string().default("private-value").meta({ secret: true }),
      force: z.boolean().default(false),
    }),
  });
  expect(JSON.stringify(summary)).not.toContain("private-value");
  const rows = usageSections(summary).flatMap((section) => section.rows);
  const compact = usageSections(summary, true).flatMap((section) => section.rows);
  expect(rows.find((row) => row.label.includes("force"))?.notes).toContain(
    "Env: TOOL_FORCE=true|false|1|0",
  );
  expect(compact.find((row) => row.label.includes("force"))).toMatchObject({
    env: "TOOL_FORCE",
    notes: [],
  });
  expect(summary.options.find((option) => option.name === "force")?.env).toBe("TOOL_FORCE");
});
