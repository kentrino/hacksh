import { it, expect } from "vite-plus/test";
import { z } from "zod";
import * as mini from "zod/mini";
import { renderUsage, summarizeUsage } from "./index.ts";

it("keeps command syntax but omits an empty listing when every child is hidden", () => {
  const command = {
    name: "tool",
    subCommands: {
      internal: { description: "Implementation detail", hidden: true },
    },
  };

  const usage = renderUsage(command);
  expect(usage).toContain("USAGE tool [OPTIONS] <COMMAND>");
  expect(usage).not.toContain("COMMANDS");
  expect(usage).not.toContain("internal");
});

it("shows an optional command placeholder when a command defines both run and subcommands", () => {
  const command = {
    name: "tool",
    run() {},
    subCommands: {
      group: {
        run() {},
        subCommands: {
          leaf: { run() {} },
        },
      },
      required: {
        subCommands: {
          leaf: { run() {} },
        },
      },
    },
  };

  expect(summarizeUsage(command).synopsis).toBe("tool [OPTIONS] [COMMAND]");
  expect(renderUsage(command)).toContain("USAGE tool [OPTIONS] [COMMAND]");
  expect(summarizeUsage(command, { commandPath: ["group"] }).synopsis).toBe(
    "tool group [OPTIONS] [COMMAND]",
  );
  expect(summarizeUsage(command, { commandPath: ["required"] }).synopsis).toBe(
    "tool required [OPTIONS] <COMMAND>",
  );
});

it.each([
  [
    "zod",
    z.object({
      positionals: z.tuple(
        [z.enum(["small", "large"]).meta({ title: "SIZE", description: "Item size" })],
        z.enum(["txt", "md"]).meta({ title: "INPUT", description: "Input files" }),
      ),
      format: z
        .enum(["json", "yaml"])
        .optional()
        .meta({ description: "Output format", valueName: "FORMAT" }),
      overwrite: z.boolean().default(false).meta({ description: "Replace existing files" }),
    }),
  ],
  [
    "zod/mini",
    mini.object({
      positionals: mini.tuple(
        [
          mini
            .enum(["small", "large"])
            .check(mini.meta({ description: "Item size" }), mini.meta({ title: "SIZE" })),
        ],
        mini
          .enum(["txt", "md"])
          .check(mini.meta({ description: "Input files" }), mini.meta({ title: "INPUT" })),
      ),
      format: mini
        .optional(mini.enum(["json", "yaml"]))
        .check(mini.meta({ description: "Output format", valueName: "FORMAT" })),
      overwrite: mini
        ._default(mini.boolean(), false)
        .check(mini.meta({ description: "Replace existing files" })),
    }),
  ],
])("renders enum choices and display metadata with %s", (_name, args) => {
  const command = {
    name: "convert",
    args,
  };
  const usage = renderUsage(command);
  expect(usage).toContain("USAGE convert [OPTIONS] <SIZE> [INPUT...]");
  expect(usage).toContain("SIZE  Item size (Choices: small, large) (Required)");
  expect(usage).toContain("INPUT...  Input files (Choices: txt, md)");
  expect(usage).toContain("--format=<FORMAT>  Output format (Choices: json, yaml)");
  expect(usage).toContain("--[no-]overwrite  Replace existing files (Default: false)");
  expect(summarizeUsage(command)).toMatchObject({
    name: "convert",
    synopsis: "convert [OPTIONS] <SIZE> [INPUT...]",
    arguments: [
      {
        name: "SIZE",
        required: true,
        variadic: false,
        valueType: "string",
        opaque: false,
        description: "Item size",
        choices: ["small", "large"],
      },
      {
        name: "INPUT",
        required: false,
        variadic: true,
        valueType: "string",
        opaque: false,
        description: "Input files",
        choices: ["txt", "md"],
      },
    ],
    options: [
      {
        name: "format",
        flags: ["--format"],
        takesValue: true,
        negatable: false,
        valueName: "FORMAT",
        valueType: "string",
        opaque: false,
        choices: ["json", "yaml"],
      },
      {
        name: "overwrite",
        flags: ["--overwrite"],
        takesValue: false,
        negatable: true,
        valueType: "boolean",
        opaque: false,
        defaultValue: false,
      },
    ],
  });
});

it.each([
  ["zod", z.object({ level: z.enum({ A: 0, B: 1, 0: "A", 1: "B" }) })],
  ["zod/mini", mini.object({ level: mini.enum({ A: 0, B: 1, 0: "A", 1: "B" }) })],
])("omits numeric enum reverse mappings from %s help", (_name, args) => {
  const usage = renderUsage({ name: "tool", args });
  expect(usage).toContain("--level=<level>  (Choices: 0, 1) (Required)");
  expect(usage).not.toContain("A, B");
});

it("renders a variadic argument as trailing and not as a named option", () => {
  const command = {
    name: "copy",
    args: z.object({
      positionals: z.tuple(
        [z.string().describe("Output directory").meta({ title: "DESTINATION" })],
        z.string().describe("Input files").meta({ title: "FILES" }),
      ),
    }),
  };
  const usage = renderUsage(command);
  expect(usage).toContain("USAGE copy [OPTIONS] <DESTINATION> [FILES...]");
  expect(usage).toContain("FILES...  Input files");
  expect(usage).toContain("OPTIONS\n\n  -h, --help  Show help");
  expect(usage).not.toContain("--positionals");
});

it("formats subcommand aliases inline on one line and hides hidden aliases", () => {
  const command = {
    name: "pkg",
    subCommands: {
      install: { alias: ["i", "add"], description: "Install packages" },
      remove: { alias: "rm" },
      list: { description: "List packages" },
      secret: { hidden: true, alias: ["s", "sec"], description: "Internal" },
    },
  };

  const usage = renderUsage(command);
  expect(usage).toContain("  install (i, add)  Install packages");
  expect(usage).toContain("  remove (rm)\n");
  expect(usage).toContain("  list  List packages");
  expect(usage).not.toContain("secret");
  expect(usage).not.toContain("(s, sec)");
});
