import { describe, it, expect } from "vite-plus/test";
import type { UsageOptionSummary, UsageArgumentSummary } from "@hacksh/plain-printer";
import type { InputValueType } from "@hacksh/schema";
import { describeCommandTree, summarizeUsage } from "./index.ts";
import { z } from "zod";
import * as mini from "zod/mini";
import type { $ZodType } from "zod/v4/core";

type ShapeCase = {
  valueType?: InputValueType;
  opaque: boolean;
};

function optionShape(args: $ZodType): UsageOptionSummary {
  const summary = summarizeUsage({ name: "tool", args: args as never }).options[0];
  if (!summary) throw new Error("expected one option");
  return summary;
}

function argumentShape(args: $ZodType): UsageArgumentSummary {
  const summary = summarizeUsage({ name: "tool", args: args as never }).arguments[0];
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
  expect(describeCommandTree({ name: "tool", args: z.object({ name: z.string() }) }).opaque).toBe(
    false,
  );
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
