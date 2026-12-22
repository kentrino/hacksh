import { dirname } from "node:path";
import { defineCommand } from "hacksh";
import { aurora, palettes } from "../aurora.ts";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import { defaults, locations } from "../scene.ts";
export const render = defineCommand({
  autoPrompt: false,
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
  async run({ args, prompt, logger, wait, signal, exec, output, capabilities }) {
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
    if (interactive && !(await prompt.confirm({ message: "Render scene?", initialValue: true }))) {
      output.println("Render cancelled.");
      return;
    }
    await wait(() => delay(600, undefined, { signal }), { message: "Loading sky palette" });
    await exec("node", ["preview-render.ts", ...(args.fail ? ["--fail"] : [])], {
      cwd: dirname(import.meta.dirname),
      stdout: "print",
      stderr: "print",
    });
    const phase = locations.indexOf(location) * 0.7;
    const edges = Array.from(
      { length: 32 },
      (_, i) => 8 + 2 * Math.sin(i / 3 + phase) + 2 * Math.sin(i / 6.5 - phase),
    );
    const { color, columns } = capabilities.stdout;
    output.println(
      aurora(
        edges,
        color && !!process.stdout.hasColors?.(256),
        palette,
        Math.min(64, columns || 64),
      ),
    );
    output.println(`Rendered ${scene.name} over ${location} in ${palette}`);
  },
});
