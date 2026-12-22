import { defineFeature } from "../feature-command.ts";
import { z } from "zod";
import { eventStream, type PrintEvent, type Printer } from "hacksh/printer";
const recordSchema = z.object({
  name: z.string(),
  count: z.number().int().optional(),
});

const stdinReadArgsSchema = z.object({
  allowTty: z
    .boolean()
    .default(false)
    .meta({ description: "Allow reading from an interactive TTY stream" }),
});

export function createEventJsonPrinter(): Printer {
  return {
    print(event: PrintEvent) {
      const target = eventStream(event) === "stdout" ? process.stdout : process.stderr;
      target.write(`${JSON.stringify(event)}\n`);
    },
  };
}

export const stdinCommands = {
  "read-text": defineFeature({
    description: "Demonstrate stdin.readText()",
    args: stdinReadArgsSchema,
    async run({ args, stdin, output }) {
      const text = await stdin.readText({ allowTTY: args.allowTty });
      output.json({ isTTY: stdin.isTTY, length: text.length, text });
    },
  }),
  "read-lines": defineFeature({
    description: "Demonstrate stdin.readLines()",
    args: stdinReadArgsSchema,
    async run({ args, stdin, output }) {
      const lines: string[] = [];
      for await (const line of stdin.readLines({ allowTTY: args.allowTty })) {
        lines.push(line);
      }
      output.json({ count: lines.length, lines });
    },
  }),
  "read-json": defineFeature({
    description: "Demonstrate stdin.readJson(schema)",
    args: stdinReadArgsSchema,
    async run({ args, stdin, output }) {
      const record = await stdin.readJson(recordSchema, { allowTTY: args.allowTty });
      output.json({ record });
    },
  }),
  "read-json-lines": defineFeature({
    description: "Demonstrate stdin.readJsonLines(schema)",
    args: stdinReadArgsSchema,
    async run({ args, stdin, output }) {
      const records: z.infer<typeof recordSchema>[] = [];
      for await (const record of stdin.readJsonLines(recordSchema, { allowTTY: args.allowTty })) {
        records.push(record);
      }
      output.json({ count: records.length, records });
    },
  }),
  "allow-unknown-args": defineFeature({
    description:
      "Demonstrate allowUnknownArgs: true with rawArgs.unknown and rawArgs.passthrough (--)",
    allowUnknownArgs: true,
    args: z.object({
      prefix: z
        .string()
        .default("forwarded")
        .meta({ alias: "p", valueName: "LABEL", description: "Known option parsed by hacksh" }),
    }),
    run({ args, rawArgs, logger, output }) {
      logger.info("Forwarding arguments with prefix {prefix}", { prefix: args.prefix });
      output.json({
        prefix: args.prefix,
        argv: rawArgs.argv,
        unknown: rawArgs.unknown,
        passthrough: rawArgs.passthrough,
      });
    },
  }),
};
