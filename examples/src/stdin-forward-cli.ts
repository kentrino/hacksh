import { realpathSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { z } from "zod";
import { defineCommand, runMain } from "hacksh";
import { eventStream, type PrintEvent, type Printer } from "hacksh/printer";

const recordSchema = z.object({
  name: z.string(),
  count: z.number().int().optional(),
});

const rootArgsSchema = z.object({
  events: z.boolean().default(false).meta({
    description: "Use a custom Printer + eventStream that writes PrintEvent JSON lines",
  }),
});

const stdinReadArgsSchema = z.object({
  allowTty: z
    .boolean()
    .default(false)
    .meta({ description: "Allow reading from an interactive TTY stream" }),
});

function createEventJsonPrinter(): Printer {
  return {
    print(event: PrintEvent) {
      const target = eventStream(event) === "stdout" ? process.stdout : process.stderr;
      target.write(`${JSON.stringify(event)}\n`);
    },
  };
}

export const stdinForwardCli = defineCommand({
  name: "stdin-forward-cli",
  version: "1.0.0",
  description: "Showcase stdin readers, allowUnknownArgs, passthrough (--), and custom Printer",
  args: rootArgsSchema,
  subCommands: {
    "read-text": defineCommand({
      description: "Demonstrate stdin.readText()",
      args: stdinReadArgsSchema,
      async run({ args, stdin, output }) {
        const text = await stdin.readText({ allowTTY: args.allowTty });
        output.json({ isTTY: stdin.isTTY, length: text.length, text });
      },
    }),
    "read-lines": defineCommand({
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
    "read-json": defineCommand({
      description: "Demonstrate stdin.readJson(schema)",
      args: stdinReadArgsSchema,
      async run({ args, stdin, output }) {
        const record = await stdin.readJson(recordSchema, { allowTTY: args.allowTty });
        output.json({ record });
      },
    }),
    "read-json-lines": defineCommand({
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
    "allow-unknown-args": defineCommand({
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
  },
  async run(ctx) {
    await ctx.showUsage();
  },
});

function isMainModule(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  return pathToFileURL(realpathSync(entry)).href === import.meta.url;
}

export function runStdinForwardCli(
  argv: readonly string[] = process.argv.slice(2),
  options?: { env?: Readonly<Record<string, string | undefined>> },
): Promise<void> {
  return runMain(stdinForwardCli, {
    argv,
    env: options?.env,
    selectPrinter: ({ rootArgs }) => (rootArgs.events ? createEventJsonPrinter() : undefined),
  });
}

if (isMainModule()) {
  await runStdinForwardCli();
}
