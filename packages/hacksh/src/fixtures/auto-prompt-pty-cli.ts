import { z } from "zod";
import { defineCommand, runMain } from "../index.ts";

const cli = defineCommand({
  name: "worktree",
  version: "1.0.0",
  subCommands: {
    list: defineCommand({
      description: "List worktrees",
      run({ output }) {
        output.json({ ran: "list" });
      },
    }),
    new: defineCommand({
      description: "Create a worktree",
      args: z.object({
        name: z
          .string()
          .min(3, "Branch name must be at least 3 chars")
          .meta({ title: "Branch name", valueName: "name", description: "Set the branch name" }),
        base: z
          .string()
          .default("HEAD")
          .meta({ valueName: "ref", description: "Start from this ref" }),
        open: z.boolean().default(false).meta({ description: "Open in your editor" }),
      }),
      run({ args, output }) {
        output.json({ ran: "new", args });
      },
    }),
    opt: defineCommand({
      description: "Optional-only command",
      args: z.object({
        verbose: z.boolean().default(true).meta({ description: "Verbose output" }),
        tag: z.string().optional().meta({ description: "Release tag" }),
      }),
      run({ args, output }) {
        output.json({ ran: "opt", args });
      },
    }),
    auth: defineCommand({
      description: "Authenticate with token",
      args: z.object({
        token: z.string().min(4).meta({
          title: "API Token",
          valueName: "token",
          secret: true,
          description: "Secret key",
        }),
        backup: z
          .string()
          .default("secret-backup-999")
          .meta({ secret: true, description: "Backup token" }),
      }),
      run({ args, output }) {
        output.json({
          ran: "auth",
          tokenMatched: args.token === "s3cr3t-xyz",
          backupMatched: args.backup === "secret-backup-999",
        });
      },
    }),
    hidden: defineCommand({
      hidden: true,
      description: "Internal command",
      run({ output }) {
        output.json({ ran: "hidden" });
      },
    }),
  },
});

await runMain(cli);
