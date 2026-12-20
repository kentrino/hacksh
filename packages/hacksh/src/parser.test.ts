import { describe, expect, it } from "vite-plus/test";
import { z } from "zod";
import * as mini from "zod/mini";
import {
  defineCommand,
  describeCommandTree,
  explainCommand,
  HackshError,
  parseArgs,
  renderUsage,
  summarizeUsage,
  type ValidationIssue,
} from "./index.ts";
import { parseCommandArgs } from "./parser.ts";
import { runTestCommand } from "./testing.ts";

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
    await expect(parseCommandArgs(command, [], { sources: { env } })).resolves.toMatchObject({
      args: { value: "environment" },
    });
    for (const alias of ["-q", "-Q"]) {
      await expect(
        parseCommandArgs(command, [alias, "cli"], { sources: { env } }),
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
    expect(error).toBeInstanceOf(HackshError);
    const detail = (error as HackshError).detail;
    expect(detail.kind).toBe("validation");
    if (detail.kind !== "validation") return;
    expect(detail.issues).toHaveLength(3);
    expect(detail.issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          arg: "<COUNT>",
          zod: expect.objectContaining({ path: ["positionals", 0] }),
        }),
        expect.objectContaining({
          arg: "<VALUE...>",
          zod: expect.objectContaining({ path: ["positionals", 2] }),
        }),
        expect.objectContaining({
          arg: "<VALUE...>",
          zod: expect.objectContaining({ path: ["positionals", 3] }),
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
    expect(error).toBeInstanceOf(HackshError);
    const detail = (error as HackshError).detail;
    if (detail.kind !== "validation") throw new Error("Expected validation detail");
    expect(detail.issues.map(({ arg }) => arg).sort()).toEqual(["<ARG2>", "<ARGS...>"]);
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
    await expect(parseCommandArgs(flags, ["--execute=1"])).resolves.toMatchObject({
      args: { execute: true },
    });
    await expect(parseCommandArgs(flags, ["--execute=0"])).resolves.toMatchObject({
      args: { execute: false },
    });
    await expect(parseCommandArgs(flags, ["--execute=no"])).rejects.toMatchObject({
      detail: {
        kind: "validation",
        issues: [expect.objectContaining({ arg: "--execute" })],
      },
    });
    for (const value of ["false", "true", "no", ""]) {
      await expect(parseCommandArgs(flags, [`--no-execute=${value}`])).rejects.toMatchObject({
        detail: {
          kind: "validation",
          issues: [
            expect.objectContaining({
              arg: "--no-execute",
              message: "does not accept a value",
            }),
          ],
        },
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
      detail: {
        kind: "validation",
        issues: [{ arg: "--caught", message: "expects true, false, 1, 0" }],
      },
    });
    await expect(parseCommandArgs(flags, ["--no-caught=false"])).rejects.toMatchObject({
      detail: {
        kind: "validation",
        issues: [{ arg: "--no-caught", message: "does not accept a value" }],
      },
    });
    await expect(
      parseCommandArgs(flags, ["--enabled=no", "--enabled", "--no-caught=", "--caught"]),
    ).rejects.toMatchObject({
      detail: {
        kind: "validation",
        issues: [
          { arg: "--enabled", message: "expects true, false, 1, 0" },
          { arg: "--no-caught", message: "does not accept a value" },
        ],
      },
    });
  });

  it("reports missing values without consuming the following option", async () => {
    const error = await parseCommandArgs(command, ["--repo", "--dry-run", "one"]).catch(
      (caught: unknown) => caught,
    );
    expect(error).toMatchObject({
      detail: { kind: "validation", issues: [{ arg: "--repo", message: "requires a value" }] },
    });
    const detail = (error as HackshError).detail;
    if (detail.kind !== "validation") throw new Error("Expected validation detail");
    expect(detail.issues[0]).not.toHaveProperty("zod");
    await expect(parseCommandArgs(command, ["--repo"])).rejects.toMatchObject({
      detail: { kind: "validation", issues: [{ arg: "--repo", message: "requires a value" }] },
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
    expect(error).toBeInstanceOf(HackshError);
    expect((error as HackshError).detail).toMatchObject({
      kind: "validation",
      issues: [
        expect.objectContaining({ arg: "--repo" }),
        expect.objectContaining({ arg: "<PR>", message: "must be positive" }),
      ],
    });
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
        mode: z.array(z.enum(["fast", "safe"])).optional(),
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
      "--mode",
      "fast",
      "--mode",
      "safe",
      "--count",
      "1",
      "--count",
      "2",
      "--note",
      "a,b",
      "--fallback",
      "set",
    ]);
    expect(parsed.args).toEqual({
      tag: ["a", "b", "c"],
      mode: ["fast", "safe"],
      count: [1, 2],
      note: "a,b",
      fallback: ["set"],
    });

    const required = await parseCommandArgs(
      defineCommand({ args: z.object({ tag: z.array(z.string()) }) }),
      [],
    ).catch((caught: unknown) => caught);
    expect(required).toMatchObject({
      detail: {
        kind: "validation",
        issues: [{ arg: "--tag", reason: "missing-argument", option: "tag" }],
      },
    });

    const element = await parseCommandArgs(command, ["--plain", "1", "--plain", "no"]).catch(
      (caught: unknown) => caught,
    );
    expect(element).toMatchObject({
      detail: {
        kind: "validation",
        issues: [
          expect.objectContaining({
            arg: "--plain (1st value)",
            reason: "invalid-value",
            zod: expect.objectContaining({ path: ["plain", 0] }),
          }),
          expect.objectContaining({
            arg: "--plain (2nd value)",
            reason: "invalid-value",
            option: "plain",
            zod: expect.objectContaining({ path: ["plain", 1] }),
          }),
        ],
      },
    });
  });

  it("parses named options that accept one JSON object", async () => {
    const command = defineCommand({
      name: "tool",
      args: z.object({
        filter: z.object({ env: z.string() }),
        bag: z.record(z.string(), z.number()).optional(),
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
    ]);
    expect(absent.args).toMatchObject({
      filter: { env: "prod" },
      scaled: 1,
      preset: { env: "dev" },
    });
    expect(absent.args).not.toHaveProperty("query");
    expect(absent.args).not.toHaveProperty("bag");

    const parsed = await parseCommandArgs(command, [
      "--filter",
      '{"env":"prod"}',
      "--bag",
      '{"n":3}',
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
      "--scaled",
      '{"a":1}',
    ]).catch((caught: unknown) => caught);
    expect(invalid).toBeInstanceOf(HackshError);
    const invalidError = invalid as HackshError;
    expect(invalidError.message).toContain("--filter: expects a JSON object");
    expect(invalidError.message).toContain("--filter: cannot be specified more than once");
    expect(invalidError.detail.kind).toBe("validation");
    if (invalidError.detail.kind !== "validation") return;
    expect(invalidError.detail.issues).toEqual([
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
    ]);
    expect(invalidError.detail.issues[0]).not.toHaveProperty("zod");

    const duplicate = await parseCommandArgs(
      defineCommand({ args: z.object({ filter: z.object({ env: z.string() }) }) }),
      ["--filter", '{"env":"prod"}', "--filter", '{"env":"dev"}', "--filter", '{"env":"stage"}'],
    ).catch((caught: unknown) => caught);
    expect(duplicate).toBeInstanceOf(HackshError);
    expect((duplicate as HackshError).message).toContain(
      "--filter: cannot be specified more than once",
    );
    expect((duplicate as HackshError).detail).toMatchObject({
      kind: "validation",
      issues: [
        expect.objectContaining({
          arg: "--filter",
          message: "cannot be specified more than once",
          reason: "duplicate-option",
          option: "filter",
        }),
      ],
    });

    const missing = await parseCommandArgs(
      defineCommand({ args: z.object({ filter: z.object({ env: z.string() }) }) }),
      [],
    ).catch((caught: unknown) => caught);
    expect(missing).toMatchObject({
      detail: {
        kind: "validation",
        issues: [{ arg: "--filter", reason: "missing-argument", option: "filter" }],
      },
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
    ).rejects.toMatchObject({
      detail: {
        kind: "validation",
        issues: [
          {
            arg: "--note",
            message: "cannot be specified more than once",
            reason: "duplicate-option",
            option: "note",
          },
        ],
      },
    });
    const failed = await parseCommandArgs(command, ["--note", "a", "--payload", "a,b"]).catch(
      (caught: unknown) => caught,
    );
    expect(failed).toBeInstanceOf(SyntaxError);
    expect((failed as SyntaxError).message).toContain("a,b");
    expect(failed).not.toBeInstanceOf(HackshError);
  });

  it("describes repeatable and JSON options in help and the command tree", () => {
    const command = defineCommand({
      name: "tool",
      args: z.object({
        tag: z.array(z.string()).meta({ alias: "t", description: "Labels" }),
        count: z.array(z.coerce.number()),
        filter: z.object({ env: z.string() }),
        bag: z.record(z.string(), z.number()).optional(),
        payload: z.string().transform((value) => JSON.parse(value) as unknown),
        scaled: z
          .object({ a: z.number() })
          .transform((value) => value.a)
          .meta({ valueName: "COUNT" }),
        note: z.string().optional(),
      }),
    });
    const usage = renderUsage(command);
    expect(usage).toContain(
      "-t, --tag=<tag>...  Labels (Repeatable) (Required) (Env: TOOL_TAG=<JSON array of strings>)",
    );
    expect(usage).toContain(
      "--count=<count>...  (Repeatable) (Required) (Env: TOOL_COUNT=<JSON array of strings>)",
    );
    expect(usage).toContain(
      "--filter=<JSON>  (JSON object) (Required) (Env: TOOL_FILTER=<JSON object>)",
    );
    expect(usage).toContain("--bag=<JSON>  (JSON object) (Env: TOOL_BAG=<JSON object>)");
    expect(usage).toContain(
      "--scaled=<COUNT>  (JSON object) (Required) (Env: TOOL_SCALED=<JSON object>)",
    );
    expect(usage).toContain("--payload=<payload>  (Required) (Env: TOOL_PAYLOAD)");
    expect(usage).toContain("--note=<note>  (Env: TOOL_NOTE)");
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
          name: "bag",
          repeatable: false,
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
    expect(summary.options.map(({ name, env }) => ({ name, env }))).toEqual([
      { name: "tag", env: "TOOL_TAG" },
      { name: "count", env: "TOOL_COUNT" },
      { name: "filter", env: "TOOL_FILTER" },
      { name: "bag", env: "TOOL_BAG" },
      { name: "payload", env: "TOOL_PAYLOAD" },
      { name: "scaled", env: "TOOL_SCALED" },
      { name: "note", env: "TOOL_NOTE" },
    ]);
  });

  it("parses repeatable scalars and single JSON objects from zod/mini", async () => {
    const command = defineCommand({
      args: mini.object({
        tag: mini.array(mini.string()),
        rule: mini.object({ a: mini.number() }),
        bag: mini.record(mini.string(), mini.number()),
      }),
    });
    await expect(
      parseCommandArgs(command, [
        "--tag",
        "a",
        "--tag",
        "b",
        "--rule",
        '{"a":1}',
        "--bag",
        '{"n":2}',
      ]),
    ).resolves.toMatchObject({
      args: { tag: ["a", "b"], rule: { a: 1 }, bag: { n: 2 } },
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
      detail: {
        kind: "validation",
        issues: [
          {
            arg: "--n (11th value)",
            reason: "invalid-value",
            zod: expect.objectContaining({ path: ["n", 10] }),
          },
        ],
      },
    });
  });

  it("accepts single-character long option names", async () => {
    const shortName = defineCommand({ args: z.object({ n: z.coerce.number() }) });
    await expect(parseCommandArgs(shortName, ["--n", "21"])).resolves.toMatchObject({
      args: { n: 21 },
    });
  });
});

describe("non-repeatable options given more than once", () => {
  const seen: unknown[] = [];
  const leaf = defineCommand({
    args: z.object({ force: z.boolean().default(false) }),
    run({ args }) {
      seen.push(args);
    },
  });
  const mid = defineCommand({
    args: z.object({ force: z.boolean().default(false) }),
    subCommands: { leaf },
  });
  const create = defineCommand({
    run({ rootArgs }) {
      seen.push(rootArgs);
    },
  });
  const cli = defineCommand({
    name: "cli",
    args: z.object({
      name: z.string().optional(),
      filter: z.object({ env: z.string() }).optional(),
      tag: z.array(z.string()).optional(),
      verbose: z.boolean().default(false).meta({ alias: "v" }),
      all: z.boolean().default(false),
      repo: z.string().optional().meta({ alias: "r" }),
      port: z.coerce.number().optional(),
      mode: z.enum(["fast", "safe"]).optional(),
      dryRun: z.boolean().default(false),
      token: z.string().optional().meta({ secret: true }),
    }),
    subCommands: { create, mid },
    run({ args }) {
      seen.push(args);
    },
  });

  function duplicate(option: string): ValidationIssue {
    return {
      arg: `--${option}`,
      message: "cannot be specified more than once",
      reason: "duplicate-option",
      option,
    };
  }

  type Expected =
    | { readonly issues: readonly ValidationIssue[] }
    | { readonly args: Record<string, unknown> };

  async function expectOutcome(argv: readonly string[], expected: Expected): Promise<void> {
    seen.length = 0;
    const result = await runTestCommand(cli, argv);
    if ("issues" in expected) {
      expect(result.exitCode).toBe(2);
      expect(result.error).toBeInstanceOf(HackshError);
      expect(result.error?.detail).toMatchObject({ kind: "validation", issues: expected.issues });
      expect(seen).toEqual([]);
    } else {
      expect(result.error).toBeUndefined();
      expect(result.exitCode).toBe(0);
      expect(seen).toHaveLength(1);
      expect(seen[0]).toMatchObject(expected.args);
    }
  }

  // One row per row of the Expected vs Actual table in issue 0060, then the boolean patterns.
  it.each<[string, readonly string[], Expected]>([
    ["pick --name a --name b", ["--name", "a", "--name", "b"], { issues: [duplicate("name")] }],
    [
      "--filter '{…}' --filter '{…}'",
      ["--filter", '{"env":"a"}', "--filter", '{"env":"b"}'],
      { issues: [duplicate("filter")] },
    ],
    ["--tag a --tag b (repeatable)", ["--tag", "a", "--tag", "b"], { args: { tag: ["a", "b"] } }],
    ["ls --verbose --verbose", ["--verbose", "--verbose"], { issues: [duplicate("verbose")] }],
    ["ls --all --no-all", ["--all", "--no-all"], { issues: [duplicate("all")] }],
    ["--repo x -r y (alias)", ["--repo", "x", "-r", "y"], { issues: [duplicate("repo")] }],
    [
      "cli --repo a create --repo b",
      ["--repo", "a", "create", "--repo", "b"],
      { issues: [duplicate("repo")] },
    ],
    [
      "mid --force leaf --force (other owner)",
      ["mid", "--force", "leaf", "--force"],
      { args: { force: true } },
    ],
    ["--port abc --port 80", ["--port", "abc", "--port", "80"], { issues: [duplicate("port")] }],
    [
      "--name a --name",
      ["--name", "a", "--name"],
      {
        issues: [
          { arg: "--name", message: "requires a value", reason: "missing-value", option: "name" },
        ],
      },
    ],
    ["-vv", ["-vv"], { issues: [duplicate("verbose")] }],
    ["--no-all --no-all", ["--no-all", "--no-all"], { issues: [duplicate("all")] }],
    ["--no-all --all", ["--no-all", "--all"], { issues: [duplicate("all")] }],
    [
      "--verbose=true --verbose=false",
      ["--verbose=true", "--verbose=false"],
      { issues: [duplicate("verbose")] },
    ],
    [
      "--verbose=true --verbose=true",
      ["--verbose=true", "--verbose=true"],
      { issues: [duplicate("verbose")] },
    ],
    [
      "--verbose --no-verbose --verbose",
      ["--verbose", "--no-verbose", "--verbose"],
      { issues: [duplicate("verbose")] },
    ],
  ])("%s", async (_invocation, argv, expected) => {
    await expectOutcome(argv, expected);
  });

  it.each<[string, readonly string[], Expected]>([
    ["same value twice", ["--name", "a", "--name", "a"], { issues: [duplicate("name")] }],
    ["enum", ["--mode", "fast", "--mode", "safe"], { issues: [duplicate("mode")] }],
    ["number", ["--port", "1", "--port", "2"], { issues: [duplicate("port")] }],
    ["camel and kebab spelling", ["--dryRun", "--dry-run"], { issues: [duplicate("dry-run")] }],
    ["negated alias", ["-v", "--no-v"], { issues: [duplicate("verbose")] }],
    [
      "JSON and scalar duplicates in occurrence order",
      ["--filter", '{"env":"a"}', "--name", "a", "--name", "b", "--filter", '{"env":"b"}'],
      { issues: [duplicate("name"), duplicate("filter")] },
    ],
    [
      "root option twice after the subcommand",
      ["create", "--repo", "a", "--repo", "b"],
      { issues: [duplicate("repo")] },
    ],
    [
      "root option before and twice after the subcommand",
      ["--repo", "a", "create", "-r", "b", "--repo", "c"],
      { issues: [duplicate("repo")] },
    ],
    [
      "unknown options keep their own issue",
      ["--zzz", "--zzz"],
      {
        issues: [
          { arg: "--zzz", message: "unexpected argument", reason: "unexpected-argument" },
          { arg: "--zzz", message: "unexpected argument", reason: "unexpected-argument" },
        ],
      },
    ],
    ["single occurrences", ["--name", "a", "--all"], { args: { name: "a", all: true } }],
  ])("%s", async (_invocation, argv, expected) => {
    await expectOutcome(argv, expected);
  });

  it("reports only missing-value for --name --name b", async () => {
    const command = defineCommand({
      args: z.object({ name: z.string(), positionals: z.tuple([z.string()]) }),
    });
    await expect(parseCommandArgs(command, ["--name", "--name", "b"])).rejects.toMatchObject({
      detail: {
        kind: "validation",
        issues: [
          { arg: "--name", message: "requires a value", reason: "missing-value", option: "name" },
        ],
      },
    });
  });

  it("leaves tokens after -- alone and lets --help win", async () => {
    seen.length = 0;
    const passthrough = await runTestCommand(cli, ["--name", "a", "--", "--name", "b"]);
    expect(passthrough.exitCode).toBe(0);
    expect(seen).toEqual([expect.objectContaining({ name: "a" })]);

    const help = await runTestCommand(cli, ["--name", "a", "--name", "b", "--help"]);
    expect(help.exitCode).toBe(0);
    expect(help.error).toBeUndefined();
  });

  it("keeps secret values out of duplicate issues", async () => {
    const result = await runTestCommand(cli, ["--token", "secret-a", "--token", "secret-b"]);
    expect(result.exitCode).toBe(2);
    expect(result.error).toBeInstanceOf(HackshError);
    expect(result.error?.detail).toMatchObject({
      kind: "validation",
      issues: [duplicate("token")],
    });
    const serialized = JSON.stringify([result.error?.message, result.events]);
    expect(serialized).not.toContain("secret-a");
    expect(serialized).not.toContain("secret-b");
  });
});

describe("shared option model across parsing, collision checks, help, and explain", () => {
  it("pairs parsing and help for camelCase, kebab-case, aliases, negation, JSON, repeatable, and builtin short overrides", async () => {
    const command = defineCommand({
      name: "tool",
      version: "1.0.0",
      args: z.object({
        hostName: z.string().optional().meta({ alias: "h" }),
        verboseOutput: z.boolean().default(true).meta({ alias: "v" }),
        "log-format": z.enum(["text", "json"]).default("text").meta({ alias: "f" }),
        tag: z.array(z.string()).optional().meta({ alias: "t" }),
        payload: z.object({ retries: z.number() }).optional().meta({ alias: "p" }),
        positionals: z.tuple([z.string().optional()]),
      }),
    });

    const usage = summarizeUsage(command);
    expect(
      usage.options.map(({ name, flags, takesValue, negatable, repeatable, valueType }) => ({
        name,
        flags,
        takesValue,
        negatable,
        repeatable,
        valueType,
      })),
    ).toEqual([
      {
        name: "host-name",
        flags: ["-h", "--host-name"],
        takesValue: true,
        negatable: false,
        repeatable: false,
        valueType: "string",
      },
      {
        name: "verbose-output",
        flags: ["-v", "--verbose-output"],
        takesValue: false,
        negatable: true,
        repeatable: false,
        valueType: "boolean",
      },
      {
        name: "log-format",
        flags: ["-f", "--log-format"],
        takesValue: true,
        negatable: false,
        repeatable: false,
        valueType: "string",
      },
      {
        name: "tag",
        flags: ["-t", "--tag"],
        takesValue: true,
        negatable: false,
        repeatable: true,
        valueType: "string",
      },
      {
        name: "payload",
        flags: ["-p", "--payload"],
        takesValue: true,
        negatable: false,
        repeatable: false,
        valueType: "json",
      },
    ]);
    expect(usage.builtins).toEqual([
      { name: "help", flags: ["--help"], description: "Show help" },
      { name: "version", flags: ["--version"], description: "Show version" },
    ]);

    const parsedCamel = await parseArgs(command, [
      "--hostName",
      "example.com",
      "--no-verboseOutput",
      "--log-format",
      "json",
      "--tag",
      "a",
      "-t",
      "b",
      "-p",
      '{"retries":3}',
      "target",
    ]);
    expect(parsedCamel.args).toEqual({
      hostName: "example.com",
      verboseOutput: false,
      "log-format": "json",
      tag: ["a", "b"],
      payload: { retries: 3 },
      positionals: ["target"],
    });

    const parsedKebabAndShorts = await parseArgs(command, [
      "-h",
      "api.local",
      "-v",
      "-f",
      "text",
      "--payload",
      '{"retries":1}',
    ]);
    expect(parsedKebabAndShorts.args).toEqual({
      hostName: "api.local",
      verboseOutput: true,
      "log-format": "text",
      payload: { retries: 1 },
      positionals: [],
    });
  });

  it("pairs root/subcommand collision checks with help option descriptors", async () => {
    const colliding = defineCommand({
      name: "tool",
      args: z.object({
        dryRun: z.boolean().default(false).meta({ alias: "d" }),
      }),
      subCommands: {
        deploy: defineCommand({
          args: z.object({
            "dry-run": z.boolean().default(false),
          }),
          run() {},
        }),
      },
    });

    const usage = summarizeUsage(colliding, { commandPath: ["deploy"] });
    expect(usage.rootOptions.map((option) => option.name)).toEqual(["dry-run"]);
    expect(usage.options.map((option) => option.name)).toEqual(["dry-run"]);
    await expect(runTestCommand(colliding, ["deploy"])).rejects.toThrow(
      /Option `--dry-run` on `deploy` collides with `--dry-run` on `tool`/,
    );
  });

  it("aligns run and explain on precedence, explicit false vs omission, and parent positionals", async () => {
    let observedRoot: Record<string, unknown> | undefined;
    let observedChild: Record<string, unknown> | undefined;
    const rootArgsSchema = z.object({
      profile: z.string().default("default-profile"),
      color: z.boolean().default(true),
      positionals: z.tuple([z.string()]),
    });
    const cli = defineCommand({
      name: "app",
      args: rootArgsSchema,
      subCommands: {
        deploy: defineCommand({
          rootArgs: rootArgsSchema,
          args: z.object({
            dryRun: z.boolean().default(false),
            note: z.string().default("default-note"),
            positionals: z.tuple([z.string()]),
          }),
          run(ctx) {
            observedRoot = { ...ctx.rootArgs };
            observedChild = { ...ctx.args };
          },
        }),
      },
    });

    const env = {
      APP_PROFILE: "env-profile",
      APP_COLOR: "true",
      APP_DEPLOY_NOTE: "env-note",
    };
    const config = {
      layers: [
        {
          scope: "project" as const,
          file: "/repo/app.config.json",
          data: {
            profile: "project-profile",
            color: true,
            deploy: { dryRun: true, note: "project-note" },
          },
        },
        {
          scope: "user" as const,
          file: "/home/.config/app/config.json",
          data: {
            profile: "user-profile",
            deploy: { note: "user-note" },
          },
        },
      ],
    };

    // Explicit false (--no-color) overrides env/config; omitted dryRun falls through to project config;
    // parent positionals are not required or passed to the subcommand.
    const argv = ["--no-color", "deploy", "prod"];
    const outcome = await runTestCommand(cli, argv, { env, config });
    expect(outcome.exitCode).toBe(0);
    expect(observedRoot).toEqual({ profile: "env-profile", color: false });
    expect(observedRoot).not.toHaveProperty("positionals");
    expect(observedChild).toEqual({
      dryRun: true,
      note: "env-note",
      positionals: ["prod"],
    });

    const explanation = await explainCommand(cli, argv, { env, config });
    expect(explanation.ok).toBe(true);
    expect(explanation.commandPath).toEqual(["deploy"]);
    expect(explanation.segments).toHaveLength(2);
    expect(explanation.segments[0]?.values).toMatchObject([
      {
        name: "profile",
        status: "set",
        source: { kind: "env", name: "APP_PROFILE" },
        value: "env-profile",
      },
      {
        name: "color",
        status: "set",
        source: { kind: "option", flag: "--no-color" },
        value: false,
      },
    ]);
    expect(explanation.segments[0]?.values.some((item) => item.kind === "argument")).toBe(false);
    expect(explanation.segments[1]?.values).toMatchObject([
      {
        name: "dry-run",
        status: "set",
        source: { kind: "config", scope: "project", keyPath: ["deploy", "dryRun"] },
        value: true,
      },
      {
        name: "note",
        status: "set",
        source: { kind: "env", name: "APP_DEPLOY_NOTE" },
        value: "env-note",
      },
      {
        name: "ARG1",
        kind: "argument",
        status: "set",
        source: { kind: "positional", position: 1 },
        value: "prod",
      },
    ]);
  });
});
