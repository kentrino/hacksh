import { dashboard } from "./commands/dashboard.ts";
import { release } from "./commands/release.ts";
import { configure } from "./commands/configure.ts";
import { render } from "./commands/render.ts";
import { list } from "./commands/list.ts";
import { config } from "./commands/config.ts";
import { realpathSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { defineCommand, runMain } from "hacksh";
export const preview = defineCommand({
  name: "preview",
  version: "1.0.0",
  description: "Compose and render a simulated aurora in your terminal",
  subCommands: {
    dashboard,
    release,
    configure,
    render,
    list,
    config,
  },
  async run(ctx) {
    await ctx.showUsage();
  },
});

const entry = process.argv[1];
if (entry && pathToFileURL(realpathSync(entry)).href === import.meta.url) {
  await runMain(preview);
}
