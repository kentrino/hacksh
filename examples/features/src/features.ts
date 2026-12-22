import { defineFeature } from "./feature-command.ts";
import { createPlainPrinter } from "hacksh/printer";
import { prompts } from "./commands/prompts.ts";
import { stdinCommands, createEventJsonPrinter } from "./commands/stdin.ts";
import { realpathSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { runMain, type describeCommandTree } from "hacksh";
import { rootArgsSchema } from "./schema.ts";
import { typesCommand } from "./commands/types.ts";
import { metaCommand } from "./commands/meta.ts";
import { contextCommand } from "./commands/context.ts";
import { execCommand } from "./commands/exec.ts";
import { logCommand } from "./commands/log.ts";
import { outputCommand } from "./commands/output.ts";
import { errorsCommand } from "./commands/errors.ts";
import { hiddenCommand } from "./commands/hidden.ts";
import { pathsCommand } from "./commands/paths.ts";
import { dataCommand } from "./commands/data.ts";
import { treeCommand } from "./commands/tree.ts";
import { explainCommand } from "./commands/explain.ts";
import { terminalUi } from "./commands/terminal-ui.ts";

const exampleDir = dirname(fileURLToPath(import.meta.url));

function getRoot(): Parameters<typeof describeCommandTree>[0] {
  return features;
}

export const features = defineFeature({
  name: "features",
  version: "1.0.0",
  description: "Try one hacksh feature at a time",
  args: rootArgsSchema,
  subCommands: {
    types: typesCommand,
    meta: metaCommand,
    exec: execCommand,
    context: contextCommand,
    ...prompts,
    ...stdinCommands,
    log: logCommand,
    output: outputCommand,
    "terminal-ui": terminalUi,
    paths: pathsCommand,
    data: dataCommand,
    tree: treeCommand(getRoot),
    errors: errorsCommand,
    hidden: hiddenCommand,
    explain: explainCommand(getRoot, exampleDir),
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

export function runFeatures(
  argv: readonly string[] = process.argv.slice(2),
  options?: { env?: Readonly<Record<string, string | undefined>> },
) {
  return runMain(features, {
    argv,
    env: options?.env,
    config: { cwd: exampleDir },
    data: { invokedAt: new Date().toISOString() },
    selectPrinter: ({ rootArgs }) => {
      if (rootArgs.events) return createEventJsonPrinter();
      if (rootArgs.ascii) return createPlainPrinter({ symbols: "ascii" });
      return undefined;
    },
  });
}

if (isMainModule()) await runFeatures();
