import { defineCommand } from "hacksh";
import { defaults } from "../scene.ts";
export const config = defineCommand({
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
});
