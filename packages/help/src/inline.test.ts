import { describe, expect, it } from "vite-plus/test";
import { z } from "zod";
import { formatInlineHelp } from "./inline.ts";

describe("formatInlineHelp", () => {
  it("formats Example and 2-space indented aligned flags without secret values", () => {
    const root = {
      name: "worktree",
      subCommands: {
        new: {
          description: "Create a worktree",
          args: z.object({
            name: z.string().meta({ valueName: "name", description: "Set the branch name" }),
            base: z
              .string()
              .default("HEAD")
              .meta({ valueName: "ref", description: "Start from this ref" }),
            open: z.boolean().default(false).meta({ description: "Open in your editor" }),
            token: z
              .string()
              .default("super-secret-value")
              .meta({ secret: true, valueName: "token", description: "Auth token" }),
          }),
          run() {},
        },
      },
    };

    const lines = formatInlineHelp(root, ["new"]);
    expect(lines[0]).toBe("Example   worktree new --name <name> --open");
    expect(lines.slice(1)).toEqual([
      "  --name <name>    Set the branch name",
      "  --base <ref>     Start from this ref",
      "  --open           Open in your editor",
      "  --token <token>  Auth token",
    ]);
    expect(lines.join("\n")).not.toContain("super-secret-value");
  });

  it("includes positional arguments and subcommand fallback when no args exist", () => {
    const root = {
      name: "app",
      subCommands: {
        copy: {
          args: z.object({
            positionals: z.tuple([
              z.string().meta({ title: "SRC", description: "Source path" }),
              z.string().optional().meta({ title: "DST", description: "Destination path" }),
            ]),
          }),
          run() {},
        },
        group: {
          subCommands: {
            list: { description: "List items", run() {} },
            hidden: { hidden: true, description: "Hidden", run() {} },
          },
        },
      },
    };

    expect(formatInlineHelp(root, ["copy"])).toEqual([
      "Example   app copy <SRC>",
      "  <SRC>  Source path",
      "  [DST]  Destination path",
    ]);
    expect(formatInlineHelp(root, ["group"])).toEqual([
      "Example   app group list",
      "  list  List items",
    ]);
  });
});
