import { describe, expect, it } from "vite-plus/test";
import { z } from "zod";
import * as mini from "zod/mini";
import {
  defineCommand,
  describeCommandTree,
  HackshValidationError,
  renderUsage,
  summarizeUsage,
} from "./index.ts";
import { parseCommandArgs } from "./parser.ts";

describe("argument parsing and validation", () => {
  const command = defineCommand({
    args: z.object({
      repo: z.string().meta({ alias: ["R", "Q"] }),
      dryRun: z
        .boolean()
        .default(false)
        .meta({ alias: ["d", "D"] }),
      verbose: z.boolean().default(true),
      positionals: z.tuple([z.string(), z.string().optional()]),
    }),
  });

  it.each([
    [
      "zod",
      z.object({
        value: z
          .string()
          .meta({ alias: ["q", "Q"], env: "CUSTOM_VALUE" })
          .optional(),
      }),
    ],
    [
      "zod/mini",
      mini.object({
        value: mini.optional(
          mini.string().check(mini.meta({ alias: ["q", "Q"], env: "CUSTOM_VALUE" })),
        ),
      }),
    ],
  ])("uses wrapped metadata for aliases and environment fallback with %s", async (_name, args) => {
    const command = defineCommand({ args });
    const env = { CUSTOM_VALUE: "environment" };
    await expect(parseCommandArgs(command, [], undefined, env)).resolves.toMatchObject({
      args: { value: "environment" },
    });
    for (const alias of ["-q", "-Q"]) {
      await expect(
        parseCommandArgs(command, [alias, "cli"], undefined, env),
      ).resolves.toMatchObject({
        args: { value: "cli" },
      });
    }
  });

  it("parses names, kebab names, aliases, equals values, flags, and negation", async () => {
    await expect(
      parseCommandArgs(command, ["-R", "a/b", "--dry-run", "--no-verbose", "one"]),
    ).resolves.toMatchObject({
      args: { repo: "a/b", dryRun: true, verbose: false, positionals: ["one"] },
    });
    await expect(
      parseCommandArgs(command, ["--repo=a/b", "--dryRun", "one"]),
    ).resolves.toMatchObject({ args: { repo: "a/b", dryRun: true, positionals: ["one"] } });
    await expect(parseCommandArgs(command, ["-Q", "a/b", "-D", "one"])).resolves.toMatchObject({
      args: { repo: "a/b", dryRun: true, positionals: ["one"] },
    });
    await expect(parseCommandArgs(command, ["-Rowner/repo", "one"])).resolves.toMatchObject({
      args: { repo: "owner/repo", positionals: ["one"] },
    });
    await expect(parseCommandArgs(command, ["-Qowner/repo", "one"])).resolves.toMatchObject({
      args: { repo: "owner/repo", positionals: ["one"] },
    });
  });

  it("keeps unknown options and positional overflow in original order", async () => {
    const result = await parseCommandArgs({ ...command, allowUnknownArgs: true }, [
      "--model",
      "one",
      "--repo=a/b",
      "two",
      "overflow",
      "--temperature=1",
      "--",
      "--sandbox",
    ]);
    expect(result.extraArgs).toEqual(["--model", "overflow", "--temperature=1"]);
    expect(result.passthrough).toEqual(["--sandbox"]);
    expect(result.args).toMatchObject({ positionals: ["one", "two"] });
  });

  it("collects trailing values after fixed positionals and preserves boundaries", async () => {
    const variadic = defineCommand({
      allowUnknownArgs: true,
      args: z.object({
        positionals: z.tuple(
          [z.string().optional()],
          z.string().transform((value) => value.toUpperCase()),
        ),
      }),
    });
    await expect(
      parseCommandArgs(variadic, ["dest", "a", "--unknown", "b", "--", "c"]),
    ).resolves.toEqual({
      args: { positionals: ["dest", "A", "B"] },
      extraArgs: ["--unknown"],
      passthrough: ["c"],
    });
    await expect(parseCommandArgs(variadic, [])).resolves.toEqual({
      args: { positionals: [] },
      extraArgs: [],
      passthrough: [],
    });
    await expect(parseCommandArgs(variadic, ["--positionals", "one"])).resolves.toEqual({
      args: { positionals: ["one"] },
      extraArgs: ["--positionals"],
      passthrough: [],
    });
  });

  it("supplies an empty array through optional and default wrappers", async () => {
    const optional = defineCommand({
      args: z.object({ positionals: z.array(z.string()).optional() }),
    });
    const defaulted = defineCommand({
      args: z.object({ positionals: z.array(z.string()).default(["fallback"]) }),
    });
    await expect(parseCommandArgs(optional, [])).resolves.toMatchObject({
      args: { positionals: [] },
    });
    await expect(parseCommandArgs(defaulted, [])).resolves.toMatchObject({
      args: { positionals: [] },
    });
  });

  it("reports positional labels while retaining the full element path", async () => {
    const variadic = defineCommand({
      args: z.object({
        positionals: z.tuple(
          [z.coerce.number().meta({ title: "COUNT" })],
          z.coerce.number().int().positive().meta({ title: "VALUE" }),
        ),
      }),
    });
    const error = await parseCommandArgs(variadic, ["x", "1", "bad", "0"]).catch(
      (caught: unknown) => caught,
    );
    expect(error).toBeInstanceOf(HackshValidationError);
    expect((error as HackshValidationError).issues).toHaveLength(3);
    expect((error as HackshValidationError).issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          arg: "<COUNT>",
          issue: expect.objectContaining({ path: ["positionals", 0] }),
        }),
        expect.objectContaining({
          arg: "<VALUE...>",
          issue: expect.objectContaining({ path: ["positionals", 2] }),
        }),
        expect.objectContaining({
          arg: "<VALUE...>",
          issue: expect.objectContaining({ path: ["positionals", 3] }),
        }),
      ]),
    );
  });

  it("labels untitled positionals by position", async () => {
    const untitled = defineCommand({
      args: z.object({ positionals: z.tuple([z.string(), z.coerce.number()], z.coerce.number()) }),
    });
    const error = await parseCommandArgs(untitled, ["a", "x", "y"]).catch(
      (caught: unknown) => caught,
    );
    expect((error as HackshValidationError).issues.map(({ arg }) => arg).sort()).toEqual([
      "<ARG2>",
      "<ARGS...>",
    ]);
  });

  it("supports zod/mini variadic arrays", async () => {
    const variadic = defineCommand({
      args: mini.object({
        positionals: mini.array(
          mini.pipe(
            mini.string(),
            mini.transform((value) => value.toUpperCase()),
          ),
        ),
      }),
    });
    await expect(parseCommandArgs(variadic, ["a", "b"])).resolves.toEqual({
      args: { positionals: ["A", "B"] },
      extraArgs: [],
      passthrough: [],
    });
  });

  it("preserves grouped unknown options once, including mixed groups", async () => {
    const grouped = defineCommand({
      allowUnknownArgs: true,
      args: z.object({ alpha: z.boolean().default(false).meta({ alias: "a" }) }),
    });
    await expect(parseCommandArgs(grouped, ["-ab", "-xy", "tail"])).resolves.toEqual({
      args: { alpha: true },
      extraArgs: ["-ab", "-xy", "tail"],
      passthrough: [],
    });
  });

  it("negates only known boolean options and preserves unknown --no-* options", async () => {
    const negated = defineCommand({
      allowUnknownArgs: true,
      args: z.object({ enabled: z.boolean().default(true) }),
    });
    await expect(parseCommandArgs(negated, ["--no-enabled", "--no-mystery"])).resolves.toEqual({
      args: { enabled: false },
      extraArgs: ["--no-mystery"],
      passthrough: [],
    });
  });

  it("accepts explicit true and false only for inline boolean values", async () => {
    const flags = defineCommand({
      args: z.object({ execute: z.boolean().default(false), mode: z.string().optional() }),
    });
    await expect(parseCommandArgs(flags, ["--execute"])).resolves.toMatchObject({
      args: { execute: true },
    });
    await expect(parseCommandArgs(flags, ["--no-execute"])).resolves.toMatchObject({
      args: { execute: false },
    });
    await expect(parseCommandArgs(flags, ["--execute=false"])).resolves.toMatchObject({
      args: { execute: false },
    });
    await expect(parseCommandArgs(flags, ["--execute=true"])).resolves.toMatchObject({
      args: { execute: true },
    });
    await expect(parseCommandArgs(flags, ["--mode=false"])).resolves.toMatchObject({
      args: { execute: false, mode: "false" },
    });
    await expect(parseCommandArgs(flags, ["--execute=no"])).rejects.toMatchObject({
      issues: [expect.objectContaining({ arg: "--execute" })],
    });
    for (const value of ["false", "true", "no", ""]) {
      await expect(parseCommandArgs(flags, [`--no-execute=${value}`])).rejects.toMatchObject({
        issues: [
          expect.objectContaining({
            arg: "--no-execute",
            message: "does not accept a value",
          }),
        ],
      });
    }
  });

  it("reports boolean syntax before schema catches and later assignments", async () => {
    const flags = defineCommand({
      args: z.object({
        caught: z.boolean().catch(true),
        enabled: z.boolean().default(false),
      }),
    });
    await expect(parseCommandArgs(flags, ["--caught=no"])).rejects.toMatchObject({
      issues: [{ arg: "--caught", message: "expects true or false" }],
    });
    await expect(parseCommandArgs(flags, ["--no-caught=false"])).rejects.toMatchObject({
      issues: [{ arg: "--no-caught", message: "does not accept a value" }],
    });
    await expect(
      parseCommandArgs(flags, ["--enabled=no", "--enabled", "--no-caught=", "--caught"]),
    ).rejects.toMatchObject({
      issues: [
        { arg: "--enabled", message: "expects true or false" },
        { arg: "--no-caught", message: "does not accept a value" },
      ],
    });
  });

  it("reports missing values without consuming the following option", async () => {
    const error = await parseCommandArgs(command, ["--repo", "--dry-run", "one"]).catch(
      (caught: unknown) => caught,
    );
    expect(error).toMatchObject({ issues: [{ arg: "--repo", message: "requires a value" }] });
    expect((error as HackshValidationError).issues[0]).not.toHaveProperty("issue");
    await expect(parseCommandArgs(command, ["--repo"])).rejects.toMatchObject({
      issues: [{ arg: "--repo", message: "requires a value" }],
    });
  });

  it("runs async validation and maps every issue to CLI names", async () => {
    const validated = defineCommand({
      args: z.object({
        repo: z
          .string()
          .regex(/^[^/]+\/[^/]+$/)
          .meta({ valueName: "OWNER/REPO" }),
        positionals: z.tuple([
          z.coerce
            .number()
            .int()
            .refine(async (value) => value > 0, "must be positive")
            .meta({ title: "PR" }),
        ]),
      }),
    });
    const error = await parseCommandArgs(validated, ["--repo", "bad", "0"]).catch(
      (caught: unknown) => caught,
    );
    expect(error).toBeInstanceOf(HackshValidationError);
    expect((error as HackshValidationError).issues).toEqual([
      expect.objectContaining({ arg: "--repo" }),
      expect.objectContaining({ arg: "<PR>", message: "must be positive" }),
    ]);
  });

  it("returns mutable schema output with defaults and transformations", async () => {
    const transformed = defineCommand({
      args: z.object({
        count: z.coerce.number().default(2),
        tag: z.string().transform((x) => x.toUpperCase()),
      }),
    });
    const result = await parseCommandArgs(transformed, ["--tag", "ok"]);
    expect(result.args).toEqual({ count: 2, tag: "OK" });
    result.args.count = 3;
    expect(result.args.count).toBe(3);
  });

  it("repeats scalar arrays and replaces defaults without comma splitting", async () => {
    const command = defineCommand({
      name: "tool",
      args: z.object({
        tag: z.array(z.string()).optional().meta({ alias: "t", description: "Labels" }),
        count: z.array(z.coerce.number()).optional(),
        plain: z.array(z.number()).optional(),
        note: z.string().optional(),
        fallback: z.array(z.string()).default(["fallback"]),
      }),
    });
    const absent = await parseCommandArgs(command, []);
    expect(absent.args).toEqual({ fallback: ["fallback"] });
    expect(absent.args).not.toHaveProperty("tag");
    expect(absent.args).not.toHaveProperty("count");

    await expect(parseCommandArgs(command, ["--tag", "a"])).resolves.toMatchObject({
      args: { tag: ["a"], fallback: ["fallback"] },
    });
    const parsed = await parseCommandArgs(command, [
      "--tag",
      "a",
      "-t",
      "b",
      "--tag=c",
      "--count",
      "1",
      "--count",
      "2",
      "--note",
      "a,b",
      "--note",
      '{"a":1}',
      "--fallback",
      "set",
    ]);
    expect(parsed.args).toEqual({
      tag: ["a", "b", "c"],
      count: [1, 2],
      note: '{"a":1}',
      fallback: ["set"],
    });

    const required = await parseCommandArgs(
      defineCommand({ args: z.object({ tag: z.array(z.string()) }) }),
      [],
    ).catch((caught: unknown) => caught);
    expect(required).toMatchObject({
      issues: [{ arg: "--tag", reason: "missing-argument", option: "tag" }],
    });

    const element = await parseCommandArgs(command, ["--plain", "1", "--plain", "no"]).catch(
      (caught: unknown) => caught,
    );
    expect(element).toMatchObject({
      issues: [
        expect.objectContaining({
          arg: "--plain (1st value)",
          reason: "invalid-value",
          issue: expect.objectContaining({ path: ["plain", 0] }),
        }),
        expect.objectContaining({
          arg: "--plain (2nd value)",
          reason: "invalid-value",
          option: "plain",
          issue: expect.objectContaining({ path: ["plain", 1] }),
        }),
      ],
    });
  });

  it("parses JSON objects once and repeats arrays of JSON objects", async () => {
    const command = defineCommand({
      name: "tool",
      args: z.object({
        filter: z.object({ env: z.string() }),
        bag: z.record(z.string(), z.number()).optional(),
        rule: z.array(z.object({ a: z.number() })).meta({ description: "Match rule" }),
        item: z.array(z.record(z.string(), z.number())).optional(),
        query: z.object({ env: z.string() }).optional(),
        preset: z.object({ env: z.string() }).default({ env: "dev" }),
        scaled: z
          .object({ a: z.number() })
          .transform((value) => value.a)
          .meta({ valueName: "COUNT" }),
      }),
    });
    const absent = await parseCommandArgs(command, [
      "--filter",
      '{"env":"prod"}',
      "--scaled",
      '{"a":1}',
      "--rule",
      '{"a":1}',
    ]);
    expect(absent.args).toMatchObject({
      filter: { env: "prod" },
      scaled: 1,
      preset: { env: "dev" },
      rule: [{ a: 1 }],
    });
    expect(absent.args).not.toHaveProperty("query");
    expect(absent.args).not.toHaveProperty("bag");
    expect(absent.args).not.toHaveProperty("item");

    const parsed = await parseCommandArgs(command, [
      "--filter",
      '{"env":"prod"}',
      "--bag",
      '{"n":3}',
      "--rule",
      '{"a":1}',
      "--rule",
      '{"a":2}',
      "--item",
      '{"k":4}',
      "--scaled",
      '{"a":2}',
      "--preset",
      '{"env":"prod"}',
      "--query",
      '{"env":"stage"}',
    ]);
    expect(parsed.args).toMatchObject({
      filter: { env: "prod" },
      bag: { n: 3 },
      rule: [{ a: 1 }, { a: 2 }],
      item: [{ k: 4 }],
      scaled: 2,
      preset: { env: "prod" },
      query: { env: "stage" },
    });

    const invalid = await parseCommandArgs(command, [
      "--filter",
      "{",
      "--filter",
      "null",
      "--bag",
      "[]",
      "--rule",
      "1",
      "--rule",
      '"x"',
      "--scaled",
      '{"a":1}',
    ]).catch((caught: unknown) => caught);
    expect(invalid).toBeInstanceOf(HackshValidationError);
    const invalidError = invalid as HackshValidationError;
    expect(invalidError.message).toContain("--filter: expects a JSON object");
    expect(invalidError.message).toContain("--filter: cannot be specified more than once");
    expect(invalidError.message).toContain("--rule (1st value): expects a JSON object");
    expect(invalidError.message).toContain("--rule (2nd value): expects a JSON object");
    expect(invalidError.issues).toEqual([
      expect.objectContaining({ arg: "--filter", reason: "invalid-json", option: "filter" }),
      expect.objectContaining({
        arg: "--filter",
        reason: "duplicate-option",
        message: "cannot be specified more than once",
      }),
      expect.objectContaining({
        arg: "--bag",
        reason: "invalid-json",
        message: "expects a JSON object",
      }),
      expect.objectContaining({ arg: "--rule (1st value)", reason: "invalid-json" }),
      expect.objectContaining({ arg: "--rule (2nd value)", reason: "invalid-json" }),
    ]);
    expect(invalidError.issues[0]).not.toHaveProperty("issue");

    const element = await parseCommandArgs(
      defineCommand({ args: z.object({ rule: z.array(z.object({ a: z.number() })) }) }),
      ["--rule", '{"a":1}', "--rule", '{"a":"x"}'],
    ).catch((caught: unknown) => caught);
    expect(element).toMatchObject({
      issues: [
        {
          arg: "--rule (2nd value)",
          reason: "invalid-value",
          option: "rule",
          issue: expect.objectContaining({ path: ["rule", 1, "a"] }),
        },
      ],
    });

    const duplicate = await parseCommandArgs(
      defineCommand({ args: z.object({ filter: z.object({ env: z.string() }) }) }),
      ["--filter", '{"env":"prod"}', "--filter", '{"env":"dev"}', "--filter", '{"env":"stage"}'],
    ).catch((caught: unknown) => caught);
    expect(duplicate).toBeInstanceOf(HackshValidationError);
    expect((duplicate as HackshValidationError).message).toContain(
      "--filter: cannot be specified more than once",
    );
    expect((duplicate as HackshValidationError).issues).toEqual([
      expect.objectContaining({
        arg: "--filter",
        message: "cannot be specified more than once",
        reason: "duplicate-option",
        option: "filter",
      }),
    ]);

    const missing = await parseCommandArgs(
      defineCommand({ args: z.object({ filter: z.object({ env: z.string() }) }) }),
      [],
    ).catch((caught: unknown) => caught);
    expect(missing).toMatchObject({
      issues: [{ arg: "--filter", reason: "missing-argument", option: "filter" }],
    });
  });

  it("keeps string options as strings, including transforms that parse JSON themselves", async () => {
    const command = defineCommand({
      name: "tool",
      args: z.object({
        note: z.string(),
        payload: z.string().transform((value) => JSON.parse(value) as unknown),
      }),
    });
    await expect(
      parseCommandArgs(command, ["--note", "a,b", "--payload", '{"a":1}']),
    ).resolves.toMatchObject({
      args: { note: "a,b", payload: { a: 1 } },
    });
    await expect(
      parseCommandArgs(command, ["--note", "a", "--note", "b", "--payload", "{}"]),
    ).resolves.toMatchObject({ args: { note: "b", payload: {} } });
    const failed = await parseCommandArgs(command, ["--note", "a", "--payload", "a,b"]).catch(
      (caught: unknown) => caught,
    );
    expect(failed).toBeInstanceOf(SyntaxError);
    expect((failed as SyntaxError).message).toContain("a,b");
    expect(failed).not.toBeInstanceOf(HackshValidationError);
  });

  it("describes repeatable and JSON options in help and the command tree", () => {
    const command = defineCommand({
      name: "tool",
      args: z.object({
        tag: z.array(z.string()).meta({ alias: "t", description: "Labels" }),
        count: z.array(z.coerce.number()),
        filter: z.object({ env: z.string() }),
        rule: z.array(z.object({ a: z.number() })).meta({ description: "Match rule" }),
        payload: z.string().transform((value) => JSON.parse(value) as unknown),
        scaled: z
          .object({ a: z.number() })
          .transform((value) => value.a)
          .meta({ valueName: "COUNT" }),
        note: z.string().optional(),
      }),
    });
    const usage = renderUsage(command);
    expect(usage).toContain("-t, --tag=<tag>...  Labels (Repeatable) (Required)");
    expect(usage).toContain("--count=<count>...  (Repeatable) (Required)");
    expect(usage).toContain("--filter=<JSON>  (JSON object) (Required)");
    expect(usage).toContain("--rule=<JSON>...  Match rule (Repeatable, JSON object) (Required)");
    expect(usage).toContain("--scaled=<COUNT>  (JSON object) (Required)");
    expect(usage).toContain("--payload=<payload>  (Required)");
    expect(usage).toContain("--note=<note>");
    expect(usage).not.toContain("--payload=<JSON>");
    expect(usage).not.toContain("--note=<note>...");
    const summary = summarizeUsage(command);
    const tree = describeCommandTree(command);
    expect(summary.options).toEqual(tree.options);
    expect(summary.options).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: "tag",
          flags: ["-t", "--tag"],
          repeatable: true,
          valueType: "string",
          valueName: "tag",
          required: true,
        }),
        expect.objectContaining({
          name: "filter",
          repeatable: false,
          valueType: "json",
          valueName: "JSON",
        }),
        expect.objectContaining({
          name: "rule",
          repeatable: true,
          valueType: "json",
          valueName: "JSON",
        }),
        expect.objectContaining({
          name: "count",
          repeatable: true,
          valueType: "number",
          opaque: false,
        }),
        expect.objectContaining({
          name: "payload",
          repeatable: false,
          valueType: "string",
          valueName: "payload",
        }),
        expect.objectContaining({
          name: "scaled",
          repeatable: false,
          valueType: "json",
          valueName: "COUNT",
          opaque: true,
        }),
        expect.objectContaining({ name: "note", repeatable: false, valueType: "string" }),
      ]),
    );
    expect(summary.options.find((option) => option.name === "filter")).not.toHaveProperty("env");
    expect(summary.options.find((option) => option.name === "tag")).not.toHaveProperty("env");
  });

  it("parses repeatable JSON objects from zod/mini", async () => {
    const command = defineCommand({
      args: mini.object({
        rule: mini.array(mini.object({ a: mini.number() })),
        bag: mini.record(mini.string(), mini.number()),
      }),
    });
    await expect(
      parseCommandArgs(command, ["--rule", '{"a":1}', "--bag", '{"n":2}']),
    ).resolves.toMatchObject({
      args: { rule: [{ a: 1 }], bag: { n: 2 } },
    });
  });

  it("labels the 11th repeated value without treating teens as first, second, or third", async () => {
    const command = defineCommand({
      args: z.object({ n: z.array(z.coerce.number().int()) }),
    });
    const argv = Array.from({ length: 11 }, (_, index) => [
      "--n",
      index === 10 ? "1.5" : "1",
    ]).flat();
    const error = await parseCommandArgs(command, argv).catch((caught: unknown) => caught);
    expect(error).toMatchObject({
      issues: [
        {
          arg: "--n (11th value)",
          reason: "invalid-value",
          issue: expect.objectContaining({ path: ["n", 10] }),
        },
      ],
    });
  });

  it("accepts single-character long option names", async () => {
    const shortName = defineCommand({ args: z.object({ n: z.coerce.number() }) });
    await expect(parseCommandArgs(shortName, ["--n", "21"])).resolves.toMatchObject({
      args: { n: 21 },
    });
  });
});
