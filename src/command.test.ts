import { describe, expect, expectTypeOf, it } from "vite-plus/test";
import { z } from "zod";
import * as mini from "zod/mini";
import { defineCommand } from "./index.ts";

describe("defineCommand", () => {
  it("infers mutable zod output and supports omitted args", () => {
    defineCommand({
      args: z.object({ positionals: z.tuple([z.coerce.number()]), label: z.string().optional() }),
      run({ args }) {
        expectTypeOf(args).toEqualTypeOf<{ positionals: [number]; label?: string }>();
        args.positionals[0] += 1;
        return;
      },
    });
    defineCommand({
      run: ({ args }) => {
        expectTypeOf(args).toBeObject();
        return;
      },
    });
  });

  it("accepts optional boolean hidden metadata without changing output inference", () => {
    const command = defineCommand({
      hidden: true,
      args: z.object({ count: z.coerce.number() }),
      run({ args }) {
        expectTypeOf(args).toEqualTypeOf<{ count: number }>();
        return;
      },
    });
    const visible = defineCommand({ hidden: false });
    const defaultVisibility = defineCommand({});

    expect(command.hidden).toBe(true);
    expect(visible.hidden).toBe(false);
    expect(defaultVisibility.hidden).toBeUndefined();
  });

  it.each([
    ["non-tuple positionals", { args: z.object({ positionals: z.string() }) }],
    [
      "optional before required",
      { args: z.object({ positionals: z.tuple([z.string().optional(), z.string()]) }) },
    ],
    ["boolean positional", { args: z.object({ positionals: z.tuple([z.boolean()]) }) }],
    ["array positional", { args: z.object({ positionals: z.tuple([z.array(z.string())]) }) }],
    [
      "positional alias metadata",
      { args: z.object({ positionals: z.tuple([z.string()]).meta({ alias: "x" }) }) },
    ],
    ["invalid alias", { args: z.object({ x: z.string().meta({ alias: "xx" }) }) }],
    [
      "duplicate alias",
      {
        args: z.object({ x: z.string().meta({ alias: "a" }), y: z.string().meta({ alias: "a" }) }),
      },
    ],
    ["negation collision", { args: z.object({ noFocus: z.boolean() }) }],
    ["builtin help collision", { args: z.object({ help: z.boolean() }) }],
    ["value-option negation collision", { args: z.object({ "no-focus": z.string() }) }],
    ["empty environment name", { args: z.object({ x: z.string().meta({ env: "" }) }) }],
    [
      "array environment name",
      { args: z.object({ x: z.array(z.string()).meta({ env: "TAGS" }) }) },
    ],
    [
      "array environment disable",
      { args: z.object({ x: z.array(z.string()).meta({ env: false }) }) },
    ],
    [
      "object environment name",
      {
        args: z.object({ x: z.object({ a: z.string() }).meta({ env: "META" }) }),
      },
    ],
    [
      "record environment name",
      { args: z.object({ x: z.record(z.string(), z.string()).meta({ env: "META" }) }) },
    ],
    ["boolean array", { args: z.object({ x: z.array(z.boolean()) }) }],
    ["nested array", { args: z.object({ x: z.array(z.array(z.string())) }) }],
    ["tuple option", { args: z.object({ x: z.tuple([z.string()]) }) }],
    ["map option", { args: z.object({ x: z.map(z.string(), z.string()) }) }],
    ["set option", { args: z.object({ x: z.set(z.string()) }) }],
  ])("rejects invalid definitions: %s", (_name, input) => {
    expect(() => defineCommand(input as never)).toThrow();
  });

  it.each([
    [z.array(z.boolean()), "an array of booleans"],
    [z.array(z.boolean()).optional(), "an array of booleans"],
    [z.array(z.array(z.string())), "an array of arrays"],
    [z.tuple([z.string()]), "a tuple schema"],
    [z.tuple([z.string()]).optional(), "a tuple schema"],
    [z.map(z.string(), z.string()), "a map schema"],
    [z.set(z.string()), "a set schema"],
    [z.array(z.tuple([z.string()])), "an array of tuple values"],
    [z.array(z.map(z.string(), z.string())), "an array of map values"],
    [z.array(z.set(z.string())), "an array of set values"],
    [z.array(z.date()), "an array of date values"],
    [z.array(z.union([z.string(), z.object({ a: z.string() })])), "an array of union values"],
  ])("rejects unsupported named option schema %s", (schema, phrase) => {
    expect(() => defineCommand({ args: z.object({ flag: schema }) })).toThrow(
      new TypeError(`Option \`flag\` cannot use ${phrase}`),
    );
  });

  it.each([
    ["objects", z.array(z.object({ a: z.number() }))],
    ["records", z.array(z.record(z.string(), z.number()))],
  ] as const)("rejects named option arrays of %s through input wrappers", (kind, array) => {
    for (const schema of [
      array,
      array.optional(),
      array.default([]),
      array.nullable(),
      array.transform((values) => values.length),
    ]) {
      expect(() => defineCommand({ args: z.object({ flag: schema }) })).toThrow(
        new TypeError(
          `Option \`flag\` cannot use an array of ${kind}; only scalar arrays are supported`,
        ),
      );
    }
  });

  it("rejects arrays with wrapped JSON object elements", () => {
    const schema = z.array(z.object({ a: z.number() }).transform(({ a }) => a));
    expect(() => defineCommand({ args: z.object({ flag: schema }) })).toThrow(
      /cannot use an array of objects/,
    );
  });

  it("accepts commands that combine positionals and subCommands", () => {
    expect(() =>
      defineCommand({
        args: z.object({ positionals: z.tuple([z.string()]) }),
        subCommands: { sub: {} },
      }),
    ).not.toThrow();
    expect(() =>
      defineCommand({
        args: z.object({ positionals: z.tuple([z.string()]) }),
        subCommands: { sub: { hidden: true } },
      }),
    ).not.toThrow();
    expect(() =>
      defineCommand({
        args: z.object({ positionals: z.array(z.string()) }),
        subCommands: { sub: {} },
      }),
    ).not.toThrow();
    expect(() =>
      defineCommand({
        args: z
          .object({ positionals: z.tuple([z.string()]) })
          .meta({ description: "Hybrid args" })
          .describe("Hybrid args"),
        subCommands: { sub: {} },
      }),
    ).not.toThrow();
    expect(() =>
      defineCommand({
        args: mini
          .object({ positionals: mini.tuple([mini.string()]) })
          .check(mini.meta({ description: "Mini hybrid args" })),
        subCommands: { sub: {} },
      }),
    ).not.toThrow();
    expect(() =>
      defineCommand({
        args: z.object({ positionals: z.tuple([z.string()]) }).refine(() => true),
        subCommands: {},
      }),
    ).not.toThrow();
  });

  it.each([
    ["refine", z.object({ positionals: z.tuple([z.string()]) }).refine(() => true)],
    ["superRefine", z.object({ positionals: z.tuple([z.string()]) }).superRefine(() => {})],
    ["transform", z.object({ positionals: z.tuple([z.string()]) }).transform((value) => value)],
    [
      "pipe",
      z
        .object({ positionals: z.tuple([z.string()]) })
        .pipe(z.object({ positionals: z.tuple([z.string()]) })),
    ],
    [
      "zod/mini check",
      mini.object({ positionals: mini.tuple([mini.string()]) }).check(mini.refine(() => true)),
    ],
  ])(
    "rejects object-level %s on commands combining positionals and subCommands",
    (_label, args) => {
      expect(() =>
        defineCommand({
          args: args as never,
          subCommands: { sub: {} },
        }),
      ).toThrow(
        new TypeError(
          "A command with both positional arguments and subcommands cannot use object-level schema checks or transforms",
        ),
      );
    },
  );

  it("accepts repeatable scalars and single JSON objects", () => {
    const all = z.literal("all");
    expect(() =>
      defineCommand({
        args: z.object({
          tag: z.array(z.string()).meta({ alias: "t" }),
          count: z.array(z.coerce.number()),
          kind: z.array(z.union([z.union([z.literal("some"), all]), all])),
          filter: z.object({ env: z.string() }),
          bag: z.record(z.string(), z.number()),
          note: z.string(),
        }),
      }),
    ).not.toThrow();
  });

  it("rejects environment names for records with the object message", () => {
    expect(() =>
      defineCommand({
        args: z.object({ bag: z.record(z.string(), z.string()).meta({ env: false }) }),
      }),
    ).toThrow(
      new TypeError("Option `bag` cannot use an environment variable because it accepts an object"),
    );
  });

  it.each([
    { alias: 1 },
    { alias: null },
    { alias: {} },
    { alias: ["a", 1] },
    { alias: "" },
    { alias: ["a", "a"] },
    { env: true },
    { env: 1 },
    { env: null },
    { valueName: 1 },
    { title: false },
    { description: [] },
  ])("rejects malformed schema metadata %j", (metadata) => {
    const schema = z
      .string()
      .meta(metadata as never)
      .optional();
    expect(() => defineCommand({ args: z.object({ value: schema }) })).toThrow(TypeError);
  });

  it.each([{ alias: "a" }, { env: "VALUE" }, { valueName: "VALUE" }])(
    "rejects option metadata on positional items and rest schemas %j",
    (metadata) => {
      const value = z.string().meta(metadata);
      expect(() => defineCommand({ args: z.object({ positionals: z.tuple([value]) }) })).toThrow(
        TypeError,
      );
      expect(() => defineCommand({ args: z.object({ positionals: z.array(value) }) })).toThrow(
        TypeError,
      );
    },
  );

  it.each(["help", "version"])("reserves the %s option on every command", (key) => {
    expect(() => defineCommand({ args: z.object({ [key]: z.string() }) })).toThrow(TypeError);
    expect(() =>
      defineCommand({
        subCommands: { child: defineCommand({ args: z.object({ [key]: z.string() }) }) },
      }),
    ).toThrow(TypeError);
  });

  it.each(["a", "db", "my-cli", "run-migrations", "s3-sync", "v2"])(
    "accepts kebab-case command and subcommand name %j",
    (name) => {
      expect(defineCommand({ name }).name).toBe(name);
      expect(
        defineCommand({ subCommands: { [name]: defineCommand({}) } }).subCommands,
      ).toHaveProperty(name);
    },
  );

  it.each([
    "",
    "myCli",
    "MyCli",
    "my_cli",
    "my cli",
    "my.cli",
    "-a",
    "a-",
    "a--b",
    "123",
    "2fa",
    "UPPER",
  ])("rejects non-kebab-case command and subcommand name %j", (name) => {
    expect(() => defineCommand({ name })).toThrow(TypeError);
    expect(() => defineCommand({ subCommands: { [name]: defineCommand({}) } })).toThrow(TypeError);
  });

  it("rejects non-string command names", () => {
    expect(() => defineCommand({ name: 123 as never })).toThrow(TypeError);
  });
});

const typedSchema = z.object({
  positionals: z.tuple([z.string().meta({ title: "REPOSITORY" })]),
  verbose: z.boolean().meta({ alias: "v" }),
});
defineCommand({
  args: typedSchema,
});
defineCommand({
  args: z.object({ positionals: z.tuple([z.string()], z.string()) }),
  run({ args }) {
    expectTypeOf(args).toEqualTypeOf<{ positionals: [string, ...string[]] }>();
    return;
  },
});

if (process.env.HACKSH_TYPE_TESTS) {
  // @ts-expect-error hidden must be boolean
  defineCommand({ hidden: "yes" });
}
