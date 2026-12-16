import { dashboard } from "./dashboard.ts";
import { environments, frameworks } from "./choices.ts";
import { realpathSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { defineCommand, runMain } from "hacksh";
import { z } from "zod";

const palettes = ["Jade & indigo", "Rose & amber", "Glacier blue"];
const locations = [
  "Tromsø, Norway",
  "Reykjavík, Iceland",
  "Fairbanks, Alaska",
  "Sapporo, Japan",
  "Kushiro, Japan",
  "Inari, Finland",
];
const defaults = { name: "Aurora", palette: palettes[0], location: locations[3] };

export const preview = defineCommand({
  name: "preview",
  version: "1.0.0",
  description: "Compose and render a simulated aurora in your terminal",
  subCommands: {
    dashboard,
    release: defineCommand({
      description: "Run checks and simulate publishing a preview release",
      autoPrompt: false,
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
    configure: defineCommand({
      description: "Configure the runtime and deployment environment for a preview",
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
    render: defineCommand({
      description: "Choose a palette and location, then render the scene",
      args: z.object({
        name: z.string().optional().meta({
          alias: "n",
          valueName: "NAME",
          description: "Set the scene name without prompting",
        }),
        yes: z.boolean().default(false).meta({
          alias: "y",
          description: "Use defaults for missing settings and skip confirmation",
        }),
        fail: z
          .boolean()
          .default(false)
          .meta({ description: "Simulate a render failure with sample settings" }),
      }),
      async run({ args, prompt, logger, wait, signal, exec, output }) {
        const interactive = !args.yes && !args.fail;
        const palette = interactive
          ? await prompt.select({
              message: "Color palette",
              options: palettes.map((value) => ({ value, label: value })),
            })
          : defaults.palette;
        const location = interactive
          ? await prompt.autocomplete({
              message: "Location",
              options: locations.map((value) => ({ value, label: value })),
            })
          : defaults.location;
        const name =
          args.name ??
          (interactive
            ? await prompt.text({ message: "Scene name", placeholder: defaults.name })
            : defaults.name);
        const scene = { name: name || defaults.name, palette, location };
        logger.info("Loaded scene settings", { scene });
        if (
          interactive &&
          !(await prompt.confirm({ message: "Render scene?", initialValue: false }))
        )
          return;
        await wait(() => delay(600, undefined, { signal }), { message: "Loading sky palette" });
        await exec("node", ["preview-render.ts", ...(args.fail ? ["--fail"] : [])], {
          cwd: import.meta.dirname,
          stdout: "print",
          stderr: "print",
        });
        output.println(`Rendered ${scene.name} over ${location} in ${palette}`);
      },
    }),
    list: defineCommand({
      description: "List available viewing locations",
      run({ output }) {
        output.println(locations.join("\n"));
      },
    }),
    config: defineCommand({
      description: "Inspect scene settings",
      subCommands: {
        show: defineCommand({
          description: "Show the default scene name, palette and location",
          run({ output }) {
            output.json(defaults);
          },
        }),
      },
      async run(ctx) {
        await ctx.showUsage();
      },
    }),
  },
  async run(ctx) {
    await ctx.showUsage();
  },
});

const entry = process.argv[1];
if (entry && pathToFileURL(realpathSync(entry)).href === import.meta.url) {
  await runMain(preview);
}
