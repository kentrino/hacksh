import { realpathSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { z } from "zod";
import { defineCommand, runMain } from "hacksh";
import { createPrettyPrinter } from "hacksh/printer";

const rootArgsSchema = z.object({
  ascii: z
    .boolean()
    .default(false)
    .meta({ description: "Render prompts and spinners with ASCII symbols" }),
});

const frameworks = [
  { value: "vite", label: "Vite", hint: "fast dev server", priority: 20 },
  { value: "node", label: "Node.js", hint: "runtime default", priority: 10 },
  { value: "deno", label: "Deno", hint: "TypeScript native", priority: 30 },
] as const;

const environments = [
  { value: "production", label: "Production", priority: 20 },
  { value: "staging", label: "Staging", hint: "safe default", priority: 10 },
] as const;

export const promptsCli = defineCommand({
  name: "prompts-cli",
  version: "1.0.0",
  description:
    "Showcase prompt.autocomplete, select, text, confirm, wait, and ASCII pretty printer",
  args: rootArgsSchema,
  subCommands: {
    autocomplete: defineCommand({
      description: "Demonstrate prompt.autocomplete with placeholder and sortBy",
      async run({ prompt, output }) {
        const framework = await prompt.autocomplete({
          message: "Choose a runtime",
          placeholder: "Type to filter...",
          options: frameworks,
          sortBy: (item) => item.priority,
        });
        output.json({ framework });
      },
    }),
    select: defineCommand({
      description: "Demonstrate prompt.select with initialValue and sortBy",
      async run({ prompt, output }) {
        const environment = await prompt.select({
          message: "Select environment",
          options: environments,
          initialValue: "staging",
          sortBy: (item) => item.priority,
        });
        output.json({ environment });
      },
    }),
    text: defineCommand({
      description: "Demonstrate prompt.text with placeholder and validate",
      async run({ prompt, output }) {
        const release = await prompt.text({
          message: "Release tag",
          placeholder: "v1.0.0",
          validate: (value) =>
            /^v\d+\.\d+\.\d+$/.test(value)
              ? undefined
              : "Use semantic version format (e.g. v1.0.0)",
        });
        output.json({ release });
      },
    }),
    confirm: defineCommand({
      description: "Demonstrate prompt.confirm with initialValue",
      async run({ prompt, output }) {
        const confirmed = await prompt.confirm({
          message: "Proceed with the operation?",
          initialValue: false,
        });
        output.json({ confirmed });
      },
    }),
    wait: defineCommand({
      description: "Demonstrate ctx.wait with persistent result and end: 'vanish'",
      args: z.object({
        durationMs: z.coerce
          .number()
          .int()
          .min(0)
          .default(250)
          .meta({ valueName: "MS", description: "Simulated wait duration in milliseconds" }),
      }),
      async run({ args, wait, signal, output }) {
        const prepared = await wait(
          async () => {
            await delay(args.durationMs, undefined, { signal });
            return { ready: true };
          },
          { message: "Preparing step (vanishes on completion)", end: "vanish" },
        );

        const finished = await wait(
          async () => {
            await delay(args.durationMs, undefined, { signal });
            return { completed: true };
          },
          { message: "Running final step" },
        );

        output.json({ prepared, finished });
      },
    }),
    release: defineCommand({
      description: "Hand the terminal between child processes, ctx.wait, and prompts",
      args: z.object({
        durationMs: z.coerce
          .number()
          .int()
          .min(0)
          .default(250)
          .meta({ valueName: "MS", description: "Simulated duration of each step" }),
      }),
      async run({ args, exec, logger, prompt, wait, signal, output }) {
        logger.info("Running checks");
        await exec(process.execPath, ["-e", `setTimeout(() => {}, ${args.durationMs})`], {
          display: false,
        });
        await wait(
          async () => {
            logger.info("Collecting changes");
            await delay(args.durationMs, undefined, { signal });
          },
          { message: "Preparing release notes" },
        );
        const title = await prompt.text({ message: "Release title" });
        const confirmed = await prompt.confirm({ message: "Publish the release?" });
        if (!confirmed) return 1;
        await exec(process.execPath, ["-e", "console.log('Published by the child process')"], {
          stdout: "inherit",
        });
        output.json({ title });
      },
    }),
    all: defineCommand({
      description: "Run all prompt kinds in sequence",
      async run({ prompt, wait, signal, logger, output }) {
        const framework = await prompt.autocomplete({
          message: "Choose a runtime",
          placeholder: "Type to filter...",
          options: frameworks,
          sortBy: (item) => item.priority,
        });
        const environment = await prompt.select({
          message: "Select environment",
          options: environments,
          initialValue: "staging",
          sortBy: (item) => item.priority,
        });
        const release = await prompt.text({
          message: "Release tag",
          placeholder: "v1.0.0",
          validate: (value) => (value.length === 0 ? "A release tag is required" : undefined),
        });
        const confirmed = await prompt.confirm({
          message: `Continue with ${framework} (${environment}) ${release}?`,
          initialValue: true,
        });
        if (!confirmed) {
          logger.warn("Cancelled by user confirmation");
          return 1;
        }
        await wait(() => delay(200, undefined, { signal }), {
          message: "Applying configuration",
        });
        output.json({ framework, environment, release, confirmed });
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

export function runPromptsCli(
  argv: readonly string[] = process.argv.slice(2),
  options?: { env?: Readonly<Record<string, string | undefined>> },
): Promise<void> {
  return runMain(promptsCli, {
    argv,
    env: options?.env,
    selectPrinter: ({ rootArgs }) =>
      rootArgs.ascii ? createPrettyPrinter({ symbols: "ascii" }) : undefined,
  });
}

if (isMainModule()) {
  await runPromptsCli();
}
