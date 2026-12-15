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
