import { describe, expect, it, vi } from "vite-plus/test";
import { z } from "zod";
import * as mini from "zod/mini";
import type { $ZodType } from "zod/v4/core";
import { defineCommand } from "./command.ts";
import { definePipeCommand, pipe, type PipeEnd } from "./pipe.ts";
import { judge, type JsonValue } from "./pipe-check-counter.ts";
import { checkPipe, type PipeCheckResult } from "./pipe-check.ts";

function producer(output: PipeEnd) {
  return definePipeCommand({ output, run() {} });
}

function consumer(input: PipeEnd) {
  return definePipeCommand({ input, run() {} });
}

function check(upstream: $ZodType, downstream: $ZodType): PipeCheckResult {
  return checkPipe(producer(pipe.json(upstream)), consumer(pipe.json(downstream)));
}

function status(upstream: $ZodType, downstream: $ZodType): string {
  const result = check(upstream, downstream);
  return result.status === "compatible" ? "compatible" : `${result.status}/${result.reason}`;
}

describe("checkPipe contract ends", () => {
  it("returns indeterminate for commands not defined with definePipeCommand", () => {
    const plain = defineCommand({ name: "x", run() {} });
    const sink = consumer(pipe.json(z.string()));
    expect(checkPipe(plain, sink)).toMatchObject({
      status: "indeterminate",
      reason: "not-pipe-command",
      path: [],
    });
    expect(checkPipe(producer(pipe.json(z.string())), plain)).toMatchObject({
      status: "indeterminate",
      reason: "not-pipe-command",
    });
  });

  it("rejects a missing upstream output or downstream input", () => {
    const string = pipe.json(z.string());
    expect(checkPipe(consumer(string), consumer(string))).toMatchObject({
      status: "incompatible",
      reason: "missing-output",
      path: [],
    });
    expect(checkPipe(producer(string), producer(string))).toMatchObject({
      status: "incompatible",
      reason: "missing-input",
      path: [],
    });
  });

  it("checks the four framing pairs and empty json output", () => {
    const schema = z.string();
    const pair = (up: PipeEnd, down: PipeEnd) => checkPipe(producer(up), consumer(down));
    expect(pair(pipe.json(schema), pipe.json(schema))).toEqual({ status: "compatible" });
    expect(pair(pipe.jsonLines(schema), pipe.jsonLines(schema))).toEqual({ status: "compatible" });
    expect(pair(pipe.json(schema), pipe.jsonLines(schema))).toEqual({ status: "compatible" });
    expect(pair(pipe.jsonLines(schema), pipe.json(schema))).toMatchObject({
      status: "incompatible",
      reason: "framing",
      path: [],
    });
    expect(pair(pipe.json(schema, { empty: true }), pipe.json(schema))).toMatchObject({
      status: "incompatible",
      reason: "empty-output",
      path: [],
    });
    expect(pair(pipe.json(schema, { empty: true }), pipe.jsonLines(schema))).toEqual({
      status: "compatible",
    });
  });

  it("compares schemas across jsonLines framing", () => {
    const result = checkPipe(
      producer(pipe.jsonLines(z.object({ id: z.string() }))),
      consumer(pipe.jsonLines(z.object({ id: z.number() }))),
    );
    expect(result).toMatchObject({ status: "incompatible", reason: "schema", path: ["id"] });
  });
});

describe("checkPipe schema comparison", () => {
  it("proves a schema compatible with itself", () => {
    const Package = z.object({
      name: z.string().min(1),
      version: z.string().regex(/^\d+\.\d+\.\d+$/),
      private: z.boolean().optional(),
      kind: z.enum(["app", "lib"]),
      tags: z.array(z.string()).max(10),
      size: z.int().nonnegative(),
      owner: z.email().nullable(),
    });
    expect(check(Package, Package)).toEqual({ status: "compatible" });
  });

  it("finds string length counterexamples and proves implied bounds", () => {
    const result = check(z.string(), z.string().min(3));
    expect(result).toMatchObject({ status: "incompatible", reason: "schema", path: [] });
    if (result.status === "incompatible") expect(result.message).toContain('""');
    expect(status(z.string().min(5), z.string().min(3))).toBe("compatible");
    expect(status(z.string().length(4), z.string().min(1).max(4))).toBe("compatible");
    expect(status(z.string().max(9), z.string().max(4))).toBe("incompatible/schema");
  });

  it("does not build counterexamples from upstream values that custom checks may block", () => {
    expect(
      status(
        z.string().refine(() => true),
        z.string().min(3),
      ),
    ).toBe("indeterminate/opaque-schema");
    const up = z.object({ a: z.string().refine(() => true), b: z.string() });
    const down = z.object({ a: z.string(), b: z.string().min(1) });
    expect(check(up, down)).toMatchObject({ status: "indeterminate", reason: "opaque-schema" });
  });

  it("ignores upstream custom checks when proving inclusion", () => {
    expect(
      status(
        z
          .string()
          .min(5)
          .refine(() => true),
        z.string().min(3),
      ),
    ).toBe("compatible");
  });

  it("does not prove inclusion into a schema with custom checks", () => {
    const schema = z.string().refine((value) => value.length > 0);
    expect(status(z.string(), schema)).toBe("indeterminate/opaque-schema");
    expect(status(schema, schema)).toBe("indeterminate/opaque-schema");
    expect(
      status(
        z.string(),
        z.string().check(() => {}),
      ),
    ).toBe("indeterminate/opaque-schema");
    expect(
      status(
        z.string(),
        z.string().superRefine(() => {}),
      ),
    ).toBe("indeterminate/opaque-schema");
  });

  it("still reports a type mismatch against a downstream custom check", () => {
    expect(
      status(
        z.number(),
        z.string().refine(() => true),
      ),
    ).toBe("incompatible/schema");
  });

  it("treats transforms, coercion, overwrites, codecs, and lazy schemas as opaque", () => {
    const opaque = "indeterminate/opaque-schema";
    expect(
      status(
        z.string().transform((value) => value),
        z.string(),
      ),
    ).toBe(opaque);
    expect(
      status(
        z.string(),
        z.string().transform((value) => value),
      ),
    ).toBe(opaque);
    expect(status(z.string(), z.coerce.string())).toBe(opaque);
    expect(status(z.string().trim(), z.string())).toBe(opaque);
    expect(status(z.string(), z.string().toLowerCase())).toBe(opaque);
    const codec = z.codec(z.string(), z.number(), { decode: Number, encode: String });
    expect(status(z.string(), codec)).toBe(opaque);
    expect(
      status(
        z.lazy(() => z.string()),
        z.string(),
      ),
    ).toBe(opaque);
    expect(status(z.string(), z.url())).toBe(opaque);
  });

  it("normalizes z.int() and z.number().int()", () => {
    expect(status(z.int(), z.number().int())).toBe("compatible");
    expect(status(z.number().int(), z.int())).toBe("compatible");
    expect(status(z.int32(), z.int())).toBe("compatible");
    expect(status(z.int(), z.int32())).toBe("incompatible/schema");
    expect(status(z.number(), z.int())).toBe("incompatible/schema");
    expect(status(z.int().gt(0), z.number().gte(1))).toBe("compatible");
    expect(status(z.number().positive(), z.number().nonnegative())).toBe("compatible");
    expect(status(z.number().nonnegative(), z.number().positive())).toBe("incompatible/schema");
    expect(status(z.number().multipleOf(5), z.number().multipleOf(5))).toBe("compatible");
    expect(status(z.int(), z.number().multipleOf(5))).toBe("incompatible/schema");
    expect(status(z.number().multipleOf(10), z.number().multipleOf(5))).toBe(
      "indeterminate/unproven",
    );
  });

  it("treats an optional upstream key as a key that may be missing", () => {
    const result = check(z.object({ a: z.string().optional() }), z.object({ a: z.string() }));
    expect(result).toMatchObject({ status: "incompatible", reason: "schema", path: ["a"] });
    // The default value skips the inner checks and is not read, so it may be anything.
    expect(status(z.object({ a: z.string().default("x") }), z.object({ a: z.string() }))).toBe(
      "indeterminate/opaque-schema",
    );
    expect(status(z.object({ a: z.string().prefault("x") }), z.object({ a: z.string() }))).toBe(
      "compatible",
    );
    // The output of `prefault` is the output of its inner type, which may be `undefined`.
    expect(
      status(z.object({ a: z.string().optional().prefault("x") }), z.object({ a: z.string() })),
    ).toBe("indeterminate/unproven");
    expect(
      status(
        z.object({ a: z.string().optional().prefault(undefined) }),
        z.object({ a: z.string() }),
      ),
    ).toBe("indeterminate/unproven");
    expect(
      status(
        z.object({
          a: z
            .string()
            .transform(() => undefined)
            .prefault("x"),
        }),
        z.object({ a: z.unknown() }),
      ),
    ).toBe("indeterminate/opaque-schema");
    // `{ a: undefined }` passes upstream and is written as `{}`, but no JSON candidate shows it.
    expect(status(z.object({ a: z.unknown() }), z.object({ a: z.unknown() }))).toBe(
      "indeterminate/unproven",
    );
  });

  it("treats an upstream optional key with a default as one that is filled in", () => {
    // Zod applies the default when the key is missing, so upstream never emits `{}`.
    expect(
      status(z.object({ a: z.string().default("x").optional() }), z.object({ a: z.string() })),
    ).toBe("indeterminate/opaque-schema");
    expect(
      status(
        z.object({ a: z.string().default("x").nullish() }),
        z.object({ a: z.string().nullable() }),
      ),
    ).toBe("indeterminate/opaque-schema");
    expect(
      status(
        z.object({ a: z.number().multipleOf(10).prefault(10).optional() }),
        z.object({ a: z.number().multipleOf(5) }),
      ),
    ).toBe("indeterminate/unproven");
    // A `prefault` value that fails the inner type makes `optional` output `undefined`.
    expect(
      status(
        z.object({ a: z.string().min(5).prefault("x").optional() }),
        z.object({ a: z.string() }),
      ),
    ).toBe("indeterminate/unproven");
    expect(
      status(
        z.object({ a: z.string().min(5).prefault("x").nullable().optional() }),
        z.object({ a: z.string().nullable() }),
      ),
    ).toBe("indeterminate/unproven");
    // A default under a union, `lazy`, or `pipe` may still fill the key in.
    for (const a of [
      z.union([z.string().default("x"), z.string().min(3)]).optional(),
      z.lazy(() => z.string().default("x")).optional(),
      z.string().default("x").pipe(z.string()).optional(),
      // Zod before 4.5 runs every union option on a missing value when one option is optional.
      z.union([z.coerce.string(), z.string().optional()]).optional(),
      z.union([z.transform(() => "x"), z.string().optional()]).optional(),
    ]) {
      expect(status(z.object({ a }), z.object({ a: z.string() }))).toBe(
        "indeterminate/opaque-schema",
      );
    }
  });

  it("lets a downstream default or optional key be omitted", () => {
    expect(status(z.object({}), z.object({ a: z.string().default("x") }))).toBe("compatible");
    // A missing key is parsed against the `prefault` value, which is not read.
    expect(status(z.object({}), z.object({ a: z.string().prefault("x") }))).toBe(
      "indeterminate/unproven",
    );
    expect(status(z.object({}), z.object({ a: z.string().min(5).prefault("x") }))).toBe(
      "indeterminate/unproven",
    );
    expect(
      status(
        z.object({ b: z.string() }),
        z.object({ b: z.string(), n: z.number().positive().prefault(0) }),
      ),
    ).toBe("indeterminate/unproven");
    expect(
      status(
        z.object({ a: z.string().min(5).optional() }),
        z.object({ a: z.string().min(5).prefault("x") }),
      ),
    ).toBe("indeterminate/unproven");
    expect(
      status(z.object({ a: z.string().optional() }), z.object({ a: z.string().optional() })),
    ).toBe("compatible");
    expect(status(z.object({}), z.object({ a: z.string() }))).toBe("incompatible/schema");
  });

  it("lets an optional key be omitted when nothing under it can fill it in", () => {
    const pair = z.union([z.string(), z.number()]);
    const event = z.discriminatedUnion("t", [
      z.object({ t: z.literal("a") }),
      z.object({ t: z.literal("b"), n: z.number() }),
    ]);
    const same = (schema: $ZodType) => status(schema, schema);
    expect(status(z.object({}), z.object({ a: pair.optional() }))).toBe("compatible");
    expect(same(z.object({ a: pair.optional() }))).toBe("compatible");
    expect(same(z.object({ a: event.optional() }))).toBe("compatible");
    expect(same(z.object({ a: pair.nullish() }))).toBe("compatible");
    expect(status(z.object({}), z.object({ a: z.date().optional() }))).toBe("compatible");
    expect(status(z.object({}), z.object({ a: z.record(z.string(), z.string()).optional() }))).toBe(
      "compatible",
    );
    expect(status(z.object({}), z.object({ a: z.string().trim().optional() }))).toBe("compatible");
  });

  it("does not let an optional key be omitted when a schema under it may fill it in", () => {
    // The `lazy` getter is not run, so a `default` or `prefault` behind it cannot be ruled out.
    expect(check(z.object({}), z.object({ a: z.lazy(() => z.string()).optional() }))).toMatchObject(
      { status: "indeterminate", reason: "opaque-schema", path: ["a"] },
    );
    expect(check(z.object({}), z.object({ a: z.string().catch("x").optional() }))).toMatchObject({
      status: "indeterminate",
      reason: "opaque-schema",
      path: ["a"],
    });
    expect(
      status(
        z.object({}),
        z.object({ a: z.union([z.string().prefault("x"), z.number()]).optional() }),
      ),
    ).toBe("indeterminate/unproven");
  });

  it("applies strip, strict, loose, and catchall object semantics", () => {
    const strict = z.strictObject({ a: z.string() });
    expect(status(z.looseObject({ a: z.string() }), strict)).toBe("incompatible/schema");
    expect(status(z.object({ a: z.string() }).catchall(z.number()), strict)).toBe(
      "incompatible/schema",
    );
    expect(status(z.object({ a: z.string() }), strict)).toBe("compatible");
    expect(check(z.object({ a: z.string(), b: z.string() }), strict)).toMatchObject({
      status: "incompatible",
      reason: "schema",
    });
    expect(status(z.object({ a: z.string(), b: z.string() }), z.object({ a: z.string() }))).toBe(
      "compatible",
    );
    expect(
      status(z.object({ a: z.string() }).catchall(z.number()), z.looseObject({ a: z.string() })),
    ).toBe("compatible");
    expect(
      status(z.looseObject({ a: z.string() }), z.object({ a: z.string() }).catchall(z.number())),
    ).toBe("incompatible/schema");
  });

  it("reports the schema path of a nested counterexample", () => {
    const up = z.object({ items: z.array(z.object({ id: z.number() })).min(1) });
    const down = z.object({ items: z.array(z.object({ id: z.int() })) });
    expect(check(up, down)).toMatchObject({
      status: "incompatible",
      reason: "schema",
      path: ["items", 0, "id"],
    });
  });

  it("compares literals, enums, booleans, null, and unions", () => {
    expect(status(z.literal("a"), z.enum(["a", "b"]))).toBe("compatible");
    expect(status(z.enum(["a", "b"]), z.literal("a"))).toBe("incompatible/schema");
    expect(status(z.enum(["a", "b"]), z.string().min(1))).toBe("compatible");
    expect(status(z.boolean(), z.union([z.literal(true), z.literal(false)]))).toBe("compatible");
    expect(status(z.string().nullable(), z.string())).toBe("incompatible/schema");
    expect(status(z.string(), z.string().nullable())).toBe("compatible");
    expect(status(z.null(), z.string().nullish())).toBe("compatible");
    expect(status(z.union([z.string(), z.number()]), z.union([z.number(), z.string()]))).toBe(
      "compatible",
    );
    expect(status(z.union([z.string(), z.number()]), z.string())).toBe("incompatible/schema");
    enum Level {
      Low = 1,
      High = 2,
    }
    expect(status(z.enum(Level), z.union([z.literal(1), z.literal(2)]))).toBe("compatible");
  });

  it("handles discriminated and exclusive unions", () => {
    const event = z.discriminatedUnion("type", [
      z.object({ type: z.literal("a"), value: z.string() }),
      z.object({ type: z.literal("b"), count: z.int() }),
    ]);
    expect(status(event, event)).toBe("compatible");
    expect(status(z.object({ type: z.literal("a"), value: z.string() }), event)).toBe("compatible");
    expect(status(z.object({ type: z.literal("c") }), event)).toBe("incompatible/schema");
    expect(status(z.string(), z.xor([z.string(), z.string().min(1)]))).toBe("incompatible/schema");
    expect(status(z.literal("a"), z.xor([z.string(), z.number()]))).toBe("compatible");
    expect(status(z.string(), z.xor([z.string(), z.number()]))).toBe("indeterminate/opaque-schema");
  });

  it("compares arrays and tuples", () => {
    expect(status(z.array(z.string()).min(2), z.array(z.string()).min(1))).toBe("compatible");
    expect(status(z.array(z.string()), z.array(z.string()).min(1))).toBe("incompatible/schema");
    expect(status(z.tuple([z.string(), z.int()]), z.array(z.union([z.string(), z.number()])))).toBe(
      "compatible",
    );
    expect(status(z.tuple([z.string()], z.int()), z.tuple([z.string()], z.number()))).toBe(
      "compatible",
    );
    expect(status(z.tuple([z.string()], z.int()), z.tuple([z.string()]))).toBe(
      "incompatible/schema",
    );
    expect(status(z.tuple([z.string(), z.string().optional()]), z.array(z.string()))).toBe(
      "indeterminate/opaque-schema",
    );
    // A union with an optional option makes its slot omittable in Zod.
    const omittable = z.tuple([z.string(), z.union([z.number(), z.string().optional()])]);
    expect(status(z.tuple([z.string()]), omittable)).toBe("indeterminate/opaque-schema");
    expect(status(omittable, z.tuple([z.string(), z.union([z.number(), z.string()])]))).toBe(
      "indeterminate/opaque-schema",
    );
  });

  it("does not count string lengths of non-BMP values in one unit", () => {
    expect(status(z.literal("😀"), z.string().min(2))).toBe("indeterminate/unproven");
    expect(status(z.enum(["😀"]), z.string().length(2))).toBe("indeterminate/unproven");
    expect(status(z.literal("😀"), z.string().max(1))).toBe("indeterminate/unproven");
    expect(status(z.literal("😀"), z.string().max(2))).toBe("compatible");
  });

  it("treats an opaque upstream field as one that may be omitted", () => {
    const down = z.object({ a: z.unknown() });
    expect(status(z.object({ a: z.string().transform(() => undefined) }), down)).toBe(
      "indeterminate/opaque-schema",
    );
    expect(status(z.object({ a: z.lazy(() => z.string().optional()) }), down)).toBe(
      "indeterminate/opaque-schema",
    );
  });

  it("accepts anything into unknown and any, and treats records as opaque", () => {
    expect(status(z.object({ a: z.string() }), z.unknown())).toBe("compatible");
    expect(
      status(
        z.string().transform((value) => value.length),
        z.any(),
      ),
    ).toBe("compatible");
    expect(status(z.unknown(), z.string())).toBe("incompatible/schema");
    expect(status(z.record(z.string(), z.number()), z.record(z.string(), z.number()))).toBe(
      "indeterminate/opaque-schema",
    );
  });

  it("reads zod/mini schemas through the same definitions", () => {
    const up = mini.object({
      name: mini.string().check(mini.minLength(3), mini.describe("name")),
      size: mini.int(),
    });
    expect(status(up, z.object({ name: z.string().min(2), size: z.number().int() }))).toBe(
      "compatible",
    );
    expect(status(mini.object({ name: mini.string() }), up)).toBe("incompatible/schema");
    expect(status(mini.string().check(mini.meta({ id: "x" })), z.string())).toBe("compatible");
  });

  it("handles recursive schemas once their shape is evaluated", () => {
    const Tree: z.ZodType<{ name: string; children?: unknown[] }> = z.object({
      name: z.string(),
      get children() {
        return z.array(Tree).optional();
      },
    });
    Tree.parse({ name: "root" });
    expect(status(Tree, Tree)).toBe("compatible");
    const Named: z.ZodType<{ name: string; children?: unknown[] }> = z.object({
      name: z.string().min(1),
      get children() {
        return z.array(Named).optional();
      },
    });
    Named.parse({ name: "root" });
    expect(check(Tree, Named)).toMatchObject({
      status: "incompatible",
      reason: "schema",
      path: ["name"],
    });
  });
});

describe("checkPipe purity", () => {
  it("does not run object field getters", () => {
    const getter = vi.fn(() => z.string());
    const schema = z.object({
      name: z.string(),
      get lazy() {
        return getter();
      },
    });
    expect(check(schema, schema)).toMatchObject({
      status: "indeterminate",
      reason: "opaque-schema",
      path: [],
    });
    expect(check(z.object({ name: z.string() }), schema)).toMatchObject({
      status: "indeterminate",
      reason: "opaque-schema",
    });
    expect(getter).not.toHaveBeenCalled();
  });

  it("does not run recursive shape getters", () => {
    const getter = vi.fn();
    const Node: z.ZodType<unknown> = z.object({
      id: z.string(),
      get next() {
        getter();
        return Node.optional();
      },
    });
    expect(status(Node, Node)).toBe("indeterminate/opaque-schema");
    expect(getter).not.toHaveBeenCalled();
  });

  it("does not read default values", () => {
    const value = vi.fn(() => "x");
    const down = z.object({ a: z.string().default(value), b: z.string().prefault(value) });
    expect(status(z.object({}), down)).toBe("indeterminate/unproven");
    expect(status(z.object({}), z.object({ a: z.string().default(value) }))).toBe("compatible");
    expect(status(z.object({ a: z.string().default(value) }), z.object({ a: z.string() }))).toBe(
      "indeterminate/opaque-schema",
    );
    expect(value).not.toHaveBeenCalled();
  });

  it("does not parse schemas or run commands", () => {
    const up = z.object({ a: z.string() });
    const down = z.object({ a: z.string().min(1) });
    const spies = [up, down].flatMap((schema) => [
      vi.spyOn(schema, "parse"),
      vi.spyOn(schema, "safeParse"),
      vi.spyOn(schema._zod, "run"),
    ]);
    const run = vi.fn();
    const result = checkPipe(
      definePipeCommand({ output: pipe.json(up), run }),
      definePipeCommand({ input: pipe.json(down), run }),
    );
    expect(result).toMatchObject({ status: "incompatible", path: ["a"] });
    for (const spy of spies) expect(spy).not.toHaveBeenCalled();
    expect(run).not.toHaveBeenCalled();
  });
});

describe("checkPipe soundness against Zod", () => {
  const samples: unknown[] = [
    null,
    true,
    0,
    -1,
    1.5,
    7,
    "",
    "ab",
    "abcdef",
    "😀",
    [],
    ["ab"],
    [1, 2],
    {},
    { a: "ab" },
    { a: "", b: 1 },
    { a: "abcdef", extra: true },
    { n: 0 },
  ];
  const schemas: $ZodType[] = [
    z.string(),
    z.string().min(3),
    z.number(),
    z.int().nonnegative(),
    z.boolean().nullable(),
    z.array(z.string()),
    z.array(z.union([z.string(), z.number()])).max(1),
    z.object({ a: z.string() }),
    z.strictObject({ a: z.string() }),
    z.looseObject({ a: z.string().optional() }),
    z.object({ a: z.string().min(3), b: z.number().default(0) }),
    z.object({ a: z.string().min(5).default("x") }),
    z.object({ a: z.string().min(5) }),
    z.object({ n: z.number().positive().default(0) }),
    z.object({ n: z.number().positive() }),
    z.object({
      a: z
        .string()
        .optional()
        .default(undefined as never),
    }),
    z.object({ a: z.string().transform(() => undefined) }),
    z.object({ a: z.unknown() }),
    z.object({ a: z.string().default("x").optional() }),
    z.object({ a: z.string().min(5).prefault("x").optional() }),
    z.object({ a: z.union([z.string().default("x"), z.number()]).optional() }),
    z.object({ a: z.union([z.string(), z.number()]).optional() }),
    z.object({ a: z.union([z.coerce.string(), z.string().optional()]).optional() }),
    z.object({ a: z.date().optional() }),
    z.object({ a: z.record(z.string(), z.string()).optional() }),
    z.object({ a: z.string().trim().optional() }),
    z.object({ a: z.string().min(5).prefault("x") }),
    z.object({ n: z.number().positive().prefault(0) }),
    z.object({ a: z.string().optional().prefault("x") }),
    z.object({
      a: z
        .string()
        .transform(() => undefined)
        .prefault("x"),
    }),
    z.tuple([z.string()]),
    z.tuple([z.string(), z.union([z.number(), z.string().optional()])]),
    z.tuple([z.string(), z.union([z.number(), z.string()])]),
    z.literal("😀"),
    z.string().min(2),
    z.string().max(1),
    z.unknown(),
  ];

  it("never calls a pair compatible when Zod rejects an emitted sample", () => {
    for (const up of schemas) {
      for (const down of schemas) {
        if (check(up, down).status !== "compatible") continue;
        for (const sample of samples) {
          const emitted = z.safeParse(up as z.ZodType, sample);
          if (!emitted.success) continue;
          const wire: unknown = JSON.parse(JSON.stringify(emitted.data) ?? "null");
          expect(z.safeParse(down as z.ZodType, wire).success).toBe(true);
        }
      }
    }
  });

  it("judges samples the way Zod parses them", () => {
    for (const schema of schemas) {
      for (const sample of samples) {
        const result = judge(schema, sample as JsonValue, []);
        if (result.kind === "unknown") continue;
        const parsed = z.safeParse(schema as z.ZodType, sample);
        expect(parsed.success).toBe(result.kind === "accept");
        if (result.kind === "accept" && result.identity && parsed.success) {
          expect(parsed.data).toEqual(sample);
        }
      }
    }
  });
});
