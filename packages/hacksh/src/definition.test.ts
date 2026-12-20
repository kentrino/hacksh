import { describe, expect, expectTypeOf, it, vi } from "vite-plus/test";
import { z } from "zod";
import * as mini from "zod/mini";
import type { $ZodType } from "zod/v4/core";
import {
  defineCommand,
  describeCommandTree,
  summarizeUsage,
  runCommand,
  type CommandTreeNode,
  type HackshError,
  type InputValueType,
  type UsageArgumentSummary,
  type UsageOptionSummary,
} from "./index.ts";
import type { PrintEvent, UsagePrintEvent } from "./printer-api.ts";
import { resolveCommandRoute } from "./run.ts";

/** Run with `onError` and reject with the reported `HackshError`, so assertions can read it. */
async function reported(
  invoke: (onError: (error: HackshError) => void) => Promise<number>,
): Promise<number> {
  let reportedError: HackshError | undefined;
  const exitCode = await invoke((error) => {
    reportedError = error;
  });
  if (reportedError !== undefined) throw reportedError;
  return exitCode;
}

type ShapeCase = {
  valueType?: InputValueType;
  opaque: boolean;
};

function optionShape(args: $ZodType): UsageOptionSummary {
  const summary = summarizeUsage(defineCommand({ name: "tool", args: args as never })).options[0];
  if (!summary) throw new Error("expected one option");
  return summary;
}

function argumentShape(args: $ZodType): UsageArgumentSummary {
  const summary = summarizeUsage(defineCommand({ name: "tool", args: args as never })).arguments[0];
  if (!summary) throw new Error("expected one argument");
  return summary;
}

function expectShape(
  summary: { valueType?: InputValueType; opaque: boolean },
  expected: ShapeCase,
) {
  expect({ valueType: summary.valueType, opaque: summary.opaque }).toEqual({
    valueType: expected.valueType,
    opaque: expected.opaque,
  });
}

describe("describeCommandTree", () => {
  it("rejects broken root trees with the same TypeError as runCommand", () => {
    const nameless = defineCommand({});
    // @ts-expect-error the root command must define a name
    expect(() => describeCommandTree(nameless)).toThrow(TypeError);

    const withRootArgs = defineCommand({ name: "tool", rootArgs: z.object({ v: z.string() }) });
    // @ts-expect-error the root command cannot define rootArgs
    expect(() => describeCommandTree(withRootArgs)).toThrow(TypeError);

    const child = defineCommand({ args: z.object({ verbose: z.boolean().optional() }) });
    const colliding = defineCommand({
      name: "tool",
      args: z.object({ verbose: z.boolean().optional() }),
      subCommands: { child },
    });
    expect(() => describeCommandTree(colliding)).toThrow(TypeError);
    expect(() => summarizeUsage(colliding)).not.toThrow();
  });

  it("exports the tree and the summary types from the package entry", () => {
    expectTypeOf(describeCommandTree).returns.toEqualTypeOf<CommandTreeNode>();
    expectTypeOf<UsageOptionSummary["opaque"]>().toEqualTypeOf<boolean>();
    expectTypeOf<UsageArgumentSummary["valueType"]>().toEqualTypeOf<InputValueType | undefined>();
    expectTypeOf<UsagePrintEvent["usage"]>().toEqualTypeOf<ReturnType<typeof summarizeUsage>>();
  });

  it("includes hidden commands, resolved inheritance, and invocation paths", () => {
    const run = vi.fn(() => 0);
    const hidden = defineCommand({ description: "secret", hidden: true });
    const leaf = defineCommand({ description: "public", run });
    const strict = defineCommand({ allowUnknownArgs: false, run });
    const root = defineCommand({
      name: "tool",
      description: "Root",
      version: "1.2.3",
      allowUnknownArgs: true,
      subCommands: {
        hidden,
        visible: defineCommand({
          name: "display-name",
          subCommands: { leaf, strict },
        }),
      },
    });

    const tree = describeCommandTree(root);
    expect(run).not.toHaveBeenCalled();
    expect(hidden).not.toHaveProperty("name");
    expect(leaf.allowUnknownArgs).toBeUndefined();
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
    const root = defineCommand({
      name: "tool",
      subCommands: {
        deploy: defineCommand({
          name: "publish",
          version: "2.0.0",
          description: "Ship it",
          subCommands: { run: defineCommand({ name: "other" }) },
        }),
      },
    });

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
    const positionals = defineCommand({
      name: "copy",
      args: z.object({
        positionals: z.tuple(
          [z.string().meta({ title: "SRC", description: "Source" })],
          z.string().meta({ title: "FILES" }),
        ),
      }),
    });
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

    const command = defineCommand({
      name: "tool",
      args: z.object({
        mode: z.enum(["fast", "safe"]).meta({ description: "Mode" }),
      }),
      subCommands: {
        hidden: defineCommand({ hidden: true, description: "skip" }),
        show: defineCommand({ description: "Show" }),
      },
    });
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

  it("derives nested environment names the same way runtime help does", async () => {
    const run = vi.fn();
    const leaf = defineCommand({
      name: "display-name",
      args: z.object({ maxRetries: z.coerce.number() }),
      run,
    });
    const root = defineCommand({
      name: "tool",
      subCommands: { db: defineCommand({ subCommands: { "run-migrations": leaf } }) },
    });
    const nested = describeCommandTree(root).commands[0]!.commands[0]!;
    expect(nested.commandPath).toEqual(["db", "run-migrations"]);
    expect(nested.name).toBe("run-migrations");
    expect(nested.options[0]).toMatchObject({
      name: "max-retries",
      valueType: "number",
      opaque: false,
      env: "TOOL_DB_RUN_MIGRATIONS_MAX_RETRIES",
    });

    const events: PrintEvent[] = [];
    await runCommand(root, ["db", "run-migrations", "--help"], {
      printer: {
        async print(event) {
          events.push(event);
        },
      },
    });
    expect(run).not.toHaveBeenCalled();
    const usage = events.find((event) => event.type === "usage");
    expect(usage?.type === "usage" ? usage.usage.options : []).toEqual(nested.options);

    const alone = describeCommandTree(leaf);
    expect(alone.commandPath).toEqual([]);
    expect(alone.options[0]?.env).toBe("DISPLAY_NAME_MAX_RETRIES");
    expect(leaf.name).toBe("display-name");
    expect(leaf).not.toHaveProperty("allowUnknownArgs");
  });

  it("does not throw when environment names collide", async () => {
    const command = defineCommand({
      name: "tool",
      args: z.object({
        left: z.string().meta({ env: "SHARED" }),
        right: z.string().meta({ env: "SHARED" }),
      }),
      run() {
        return 0;
      },
    });
    expect(describeCommandTree(command).options.map((option) => option.env)).toEqual([
      "SHARED",
      "SHARED",
    ]);
    await expect(runCommand(command, ["--left", "a", "--right", "b"])).rejects.toThrow(TypeError);
  });

  it("marks an args object refine, superRefine, or transform without marking a plain field", () => {
    const cases = [
      z.object({ name: z.string() }).refine(() => true),
      z.object({ name: z.string() }).superRefine(() => undefined),
      z.object({ name: z.string() }).transform((value) => value),
      mini.object({ name: mini.string() }).check(mini.refine(() => true)),
      mini.object({ name: mini.string() }).check(mini.superRefine(() => undefined)),
      mini.pipe(
        mini.object({ name: mini.string() }),
        mini.transform((value) => value),
      ),
    ];
    for (const args of cases) {
      const node = describeCommandTree({
        name: "tool",
        args: args as never,
      });
      expect(node.opaque).toBe(true);
      expect(node.options[0]).toMatchObject({ valueType: "string", opaque: false });
    }
    expect(
      describeCommandTree(defineCommand({ name: "tool", args: z.object({ name: z.string() }) }))
        .opaque,
    ).toBe(false);
  });
});

describe.each([
  [
    "zod",
    {
      plain: z.string(),
      min: z.string().min(2),
      regex: z.string().regex(/^a/),
      refine: z.string().refine(() => true),
      superRefine: z.string().superRefine(() => undefined),
      transform: z.string().transform((value) => value),
      number: z.number(),
      coerceNumber: z.coerce.number(),
      coerceNumberMin: z.coerce.number().min(1),
      boolean: z.boolean(),
      coerceBoolean: z.coerce.boolean(),
      enum: z.enum(["fast", "safe"]),
      enumRefine: z.enum(["fast", "safe"]).refine(() => true),
      numericEnum: z.enum({ A: 0, B: 1, 0: "A", 1: "B" }),
      literal: z.literal("only"),
      optional: z.string().optional(),
      defaulted: z.string().default("x"),
      prefault: z.string().prefault("x"),
      nullable: z.string().nullable(),
      readonly: z.string().readonly(),
      pipe: z.string().pipe(z.coerce.number()),
      union: z.union([z.string(), z.number()]),
      date: z.date(),
      email: z.email(),
      int: z.int(),
      arrayMin: z.object({
        positionals: z.array(z.string().meta({ title: "FILES" })).min(1),
      }),
      arrayPlain: z.object({
        positionals: z.array(z.string().meta({ title: "FILES" })),
      }),
      described: z.string().meta({ description: "A value" }),
    },
  ],
  [
    "zod/mini",
    {
      plain: mini.string(),
      min: mini.string().check(mini.minLength(2)),
      regex: mini.string().check(mini.regex(/^a/)),
      refine: mini.string().check(mini.refine(() => true)),
      superRefine: mini.string().check(mini.superRefine(() => undefined)),
      transform: mini.pipe(
        mini.string(),
        mini.transform((value) => value),
      ),
      number: mini.number(),
      coerceNumber: mini.coerce.number(),
      coerceNumberMin: mini.coerce.number().check(mini.minimum(1)),
      boolean: mini.boolean(),
      coerceBoolean: mini.coerce.boolean(),
      enum: mini.enum(["fast", "safe"]),
      enumRefine: mini.enum(["fast", "safe"]).check(mini.refine(() => true)),
      numericEnum: mini.enum({ A: 0, B: 1, 0: "A", 1: "B" }),
      literal: mini.literal("only"),
      optional: mini.optional(mini.string()),
      defaulted: mini._default(mini.string(), "x"),
      prefault: mini.prefault(mini.string(), "x"),
      nullable: mini.nullable(mini.string()),
      readonly: mini.readonly(mini.string()),
      pipe: mini.pipe(mini.string(), mini.coerce.number()),
      union: mini.union([mini.string(), mini.number()]),
      date: mini.date(),
      email: mini.email(),
      int: mini.int(),
      arrayMin: mini.object({
        positionals: mini
          .array(mini.string().check(mini.meta({ title: "FILES" })))
          .check(mini.minSize(1) as never),
      }),
      arrayPlain: mini.object({
        positionals: mini.array(mini.string().check(mini.meta({ title: "FILES" }))),
      }),
      described: mini.string().check(mini.meta({ description: "A value" })),
    },
  ],
] as const)("input shape with %s", (_name, api) => {
  function field(schema: $ZodType) {
    return _name === "zod"
      ? z.object({ value: schema as z.ZodType })
      : mini.object({ value: schema });
  }

  it("classifies plain values, wrappers, and non-expressible schemas", () => {
    const cases: Array<[string, $ZodType, ShapeCase]> = [
      ["plain", api.plain, { valueType: "string", opaque: false }],
      ["min", api.min, { valueType: "string", opaque: true }],
      ["regex", api.regex, { valueType: "string", opaque: true }],
      ["refine", api.refine, { valueType: "string", opaque: true }],
      ["superRefine", api.superRefine, { valueType: "string", opaque: true }],
      ["transform", api.transform, { valueType: "string", opaque: true }],
      ["number", api.number, { valueType: "number", opaque: false }],
      ["coerce.number", api.coerceNumber, { valueType: "number", opaque: false }],
      ["coerce.number.min", api.coerceNumberMin, { valueType: "number", opaque: true }],
      ["boolean", api.boolean, { valueType: "boolean", opaque: false }],
      ["coerce.boolean", api.coerceBoolean, { valueType: "boolean", opaque: false }],
      ["enum", api.enum, { valueType: "string", opaque: false }],
      ["enum.refine", api.enumRefine, { valueType: "string", opaque: true }],
      ["numeric enum", api.numericEnum, { opaque: true }],
      ["literal", api.literal, { valueType: "string", opaque: true }],
      ["optional", api.optional, { valueType: "string", opaque: false }],
      ["default", api.defaulted, { valueType: "string", opaque: false }],
      ["prefault", api.prefault, { valueType: "string", opaque: false }],
      ["nullable", api.nullable, { valueType: "string", opaque: false }],
      ["readonly", api.readonly, { valueType: "string", opaque: false }],
      ["pipe", api.pipe, { valueType: "string", opaque: true }],
      ["union", api.union, { opaque: true }],
      ["date", api.date, { opaque: true }],
      ["email", api.email, { valueType: "string", opaque: true }],
      ["int", api.int, { valueType: "number", opaque: true }],
      ["described", api.described, { valueType: "string", opaque: false }],
    ];
    for (const [label, schema, expected] of cases) {
      const summary = optionShape(field(schema));
      expect({ label, takesValue: summary.takesValue, ...expected }).toMatchObject({
        label,
        takesValue: expected.valueType !== "boolean",
      });
      expectShape(summary, expected);
    }
  });

  it("marks a variadic array length check as opaque and leaves a plain array expressible", () => {
    expectShape(argumentShape(api.arrayMin), { valueType: "string", opaque: true });
    expect(argumentShape(api.arrayMin)).toMatchObject({
      name: "FILES",
      required: false,
      variadic: true,
    });
    expectShape(argumentShape(api.arrayPlain), { valueType: "string", opaque: false });
  });
});

describe("resolveCommandRoute", () => {
  const run = vi.fn(() => 0);
  const hidden = defineCommand({ hidden: true, run });
  const leaf = defineCommand({
    name: "display-name",
    args: z.object({ maxRetries: z.coerce.number().optional() }),
    run,
  });
  const root = defineCommand({
    name: "tool",
    args: z.object({ verbose: z.boolean().default(false) }),
    subCommands: {
      hidden,
      db: defineCommand({ subCommands: { "run-migrations": leaf } }),
    },
    run,
  });

  it("matches a nested command, keeps passthrough, and does not run it", () => {
    const route = resolveCommandRoute(root, ["--verbose", "db", "run-migrations", "--", "extra"]);
    expect(run).not.toHaveBeenCalled();
    expect(route.command).toBe(leaf);
    expect(route.commandPath).toEqual(["db", "run-migrations"]);
    expect(route.command.name).toBe("display-name");
    expect(leaf).not.toHaveProperty("allowUnknownArgs");
    expect(route.rest).toEqual([]);
    expect(route.unknownToken).toBeUndefined();
    expect(route.tokenized.passthrough).toEqual(["extra"]);
    expect(route.candidates).toEqual([]);
    expect(route.parents.map((parent) => parent.name)).toEqual(["tool", "db"]);
  });

  it("stops on a partial path and lists the next subcommand keys", () => {
    const route = resolveCommandRoute(root, ["db"]);
    expect(route.commandPath).toEqual(["db"]);
    expect(route.rest).toEqual([]);
    expect(route.unknownToken).toBeUndefined();
    expect(route.candidates).toEqual(["run-migrations"]);
    expect(run).not.toHaveBeenCalled();
  });

  it("reports an unknown token and the sibling keys without throwing", async () => {
    const route = resolveCommandRoute(root, ["db", "nope", "more"]);
    expect(route.commandPath).toEqual(["db"]);
    expect(route.unknownToken).toBe("nope");
    expect(route.rest).toEqual(["nope", "more"]);
    expect(route.candidates).toEqual(["run-migrations"]);
    expect(run).not.toHaveBeenCalled();

    const rootRoute = resolveCommandRoute(root, ["missing"]);
    expect(rootRoute.command).toBe(root);
    expect(rootRoute.commandPath).toEqual([]);
    expect(rootRoute.unknownToken).toBe("missing");
    expect(rootRoute.candidates).toEqual(["hidden", "db"]);
    await expect(
      reported((onError) => runCommand(root, ["missing"], { onError })),
    ).rejects.toMatchObject({
      message: "Unknown command `missing`",
      detail: {
        kind: "usage",
        reason: "unknown-command",
        route: { commandPath: [], token: "missing", candidates: ["db"] },
      },
    });
  });

  it("does not route tokens after --", () => {
    const blocked = resolveCommandRoute(root, ["--", "db"]);
    expect(blocked.command).toBe(root);
    expect(blocked.commandPath).toEqual([]);
    expect(blocked.unknownToken).toBeUndefined();
    expect(blocked.tokenized.passthrough).toEqual(["db"]);
    expect(blocked.candidates).toEqual(["hidden", "db"]);

    const nested = resolveCommandRoute(root, ["db", "--", "run-migrations"]);
    expect(nested.commandPath).toEqual(["db"]);
    expect(nested.tokenized.passthrough).toEqual(["run-migrations"]);
    expect(nested.candidates).toEqual(["run-migrations"]);
    expect(run).not.toHaveBeenCalled();
  });
});
