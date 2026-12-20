import { expect, it, vi } from "vite-plus/test";
import { z } from "zod";
import { describeCommandTree, summarizeUsage } from "./index.ts";

it("includes hidden commands, resolved inheritance, and invocation paths", () => {
  const run = vi.fn(() => 0);
  const hidden = { description: "secret", hidden: true };
  const leaf = { description: "public", run };
  const strict = { allowUnknownArgs: false, run };
  const root = {
    name: "tool",
    description: "Root",
    version: "1.2.3",
    allowUnknownArgs: true,
    subCommands: {
      hidden,
      visible: {
        name: "display-name",
        subCommands: { leaf, strict },
      },
    },
  };

  const tree = describeCommandTree(root);
  expect(run).not.toHaveBeenCalled();
  expect(hidden).not.toHaveProperty("name");
  expect(leaf).not.toHaveProperty("allowUnknownArgs");
  expect(strict.allowUnknownArgs).toBe(false);

  expect(tree).toMatchObject({
    name: "tool",
    commandPath: [],
    version: "1.2.3",
    description: "Root",
    hidden: false,
    runnable: false,
    allowUnknownArgs: true,
    opaque: false,
  });
  expect(tree.commands.map((command) => command.name)).toEqual(["hidden", "visible"]);
  expect(tree.commands[0]).toMatchObject({
    name: "hidden",
    commandPath: ["hidden"],
    hidden: true,
    runnable: false,
    allowUnknownArgs: true,
  });
  const visible = tree.commands[1]!;
  expect(visible).toMatchObject({
    name: "visible",
    commandPath: ["visible"],
    allowUnknownArgs: true,
    runnable: false,
  });
  expect(visible.commands).toMatchObject([
    {
      name: "leaf",
      commandPath: ["visible", "leaf"],
      description: "public",
      hidden: false,
      runnable: true,
      allowUnknownArgs: true,
    },
    {
      name: "strict",
      commandPath: ["visible", "strict"],
      runnable: true,
      allowUnknownArgs: false,
    },
  ]);

  expect(summarizeUsage(root).commands).toEqual([{ name: "visible" }]);
  expect(summarizeUsage(root).arguments).toEqual(tree.arguments);
  expect(summarizeUsage(root).options).toEqual(tree.options);
});

it("identifies a subcommand by its key, not by its name", () => {
  const root = {
    name: "tool",
    subCommands: {
      deploy: {
        name: "publish",
        version: "2.0.0",
        description: "Ship it",
        subCommands: { run: { name: "other" } },
      },
    },
  };

  const tree = describeCommandTree(root);
  expect(tree.name).toBe("tool");
  expect(tree.commands[0]?.name).toBe("deploy");
  expect(tree.commands[0]?.commands[0]?.name).toBe("run");

  const summary = summarizeUsage(root, { commandPath: ["deploy"] });
  expect(summary.name).toBe("deploy");
  expect(summary.heading).toBe("Ship it (deploy v2.0.0)");
  expect(summarizeUsage(root, { commandPath: ["deploy", "run"] }).name).toBe("run");
  expect(summarizeUsage(root).name).toBe("tool");
});

it("uses the same argument and option summaries as help, and filters hidden children only there", () => {
  const positionals = {
    name: "copy",
    args: z.object({
      positionals: z.tuple(
        [z.string().meta({ title: "SRC", description: "Source" })],
        z.string().meta({ title: "FILES" }),
      ),
    }),
  };
  const positionalTree = describeCommandTree(positionals);
  const positionalUsage = summarizeUsage(positionals);
  expect(positionalUsage.arguments).toEqual(positionalTree.arguments);
  expect(positionalUsage.arguments).toEqual([
    {
      name: "SRC",
      required: true,
      variadic: false,
      valueType: "string",
      opaque: false,
      description: "Source",
      secret: false,
    },
    {
      name: "FILES",
      required: false,
      variadic: true,
      valueType: "string",
      opaque: false,
      secret: false,
    },
  ]);

  const command = {
    name: "tool",
    args: z.object({
      mode: z.enum(["fast", "safe"]).meta({ description: "Mode" }),
    }),
    subCommands: {
      hidden: { hidden: true, description: "skip" },
      show: { description: "Show" },
    },
  };
  const tree = describeCommandTree(command);
  const usage = summarizeUsage(command);
  expect(usage.options).toEqual(tree.options);
  expect(usage.options).toEqual([
    {
      name: "mode",
      flags: ["--mode"],
      takesValue: true,
      negatable: false,
      valueName: "mode",
      valueType: "string",
      opaque: false,
      required: true,
      repeatable: false,
      description: "Mode",
      choices: ["fast", "safe"],
      env: "TOOL_MODE",
      secret: false,
    },
  ]);
  expect(tree.commands.map((child) => child.name)).toEqual(["hidden", "show"]);
  expect(usage.commands).toEqual([{ name: "show", description: "Show" }]);
});

it("records child aliases once per node, omits empty and root aliases, and resolves alias paths", () => {
  const root = {
    name: "tool",
    alias: "t",
    subCommands: {
      install: {
        alias: ["i", "add"],
        description: "Install packages",
        args: z.object({ registry: z.string().optional() }),
      },
      plain: {
        alias: [],
        description: "No aliases",
      },
      secret: {
        hidden: true,
        alias: "s",
        description: "Hidden",
      },
    },
  };

  const tree = describeCommandTree(root);
  expect(tree).not.toHaveProperty("aliases");
  expect(tree.commands).toHaveLength(3);
  expect(tree.commands[0]).toMatchObject({
    name: "install",
    aliases: ["i", "add"],
    commandPath: ["install"],
  });
  expect(tree.commands[1]).toMatchObject({ name: "plain", commandPath: ["plain"] });
  expect(tree.commands[1]).not.toHaveProperty("aliases");
  expect(tree.commands[2]).toMatchObject({
    name: "secret",
    aliases: ["s"],
    hidden: true,
    commandPath: ["secret"],
  });

  const parentUsage = summarizeUsage(root);
  expect(parentUsage.commands).toEqual([
    { name: "install", aliases: ["i", "add"], description: "Install packages" },
    { name: "plain", description: "No aliases" },
  ]);

  const viaAlias = summarizeUsage(root, { commandPath: ["i"] });
  expect(viaAlias.name).toBe("install");
  expect(viaAlias.synopsis).toBe("tool install [OPTIONS]");
  expect(viaAlias.options[0]?.env).toBe("TOOL_INSTALL_REGISTRY");
});
