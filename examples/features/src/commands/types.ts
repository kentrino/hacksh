import { defineFeature } from "../feature-command.ts";
import { rootArgsSchema } from "../schema.ts";
import { z } from "zod";

export const typesCommand = defineFeature({
  description: "Demonstrate positionals, scalars, booleans, enums, arrays, objects, and records",
  rootArgs: rootArgsSchema,
  args: z.object({
    positionals: z.tuple(
      [z.enum(["small", "large"]).meta({ title: "SIZE", description: "Required enum positional" })],
      z.string().meta({ title: "ITEMS", description: "Variadic positional rest" }),
    ),
    count: z.coerce
      .number()
      .int()
      .min(1)
      .default(1)
      .meta({ alias: "c", valueName: "COUNT", description: "Coerced integer option" }),
    overwrite: z
      .boolean()
      .default(true)
      .meta({ description: "Default-true flag (disable with --no-overwrite)" }),
    tag: z
      .array(z.string())
      .default([])
      .meta({ alias: "t", valueName: "TAG", description: "Repeatable scalar array option" }),
    filter: z
      .object({
        region: z.string().optional(),
        canary: z.boolean().optional(),
      })
      .optional()
      .meta({ valueName: "JSON", description: "JSON object option" }),
    labels: z
      .record(z.string(), z.string())
      .optional()
      .meta({ valueName: "JSON", description: "JSON record option" }),
  }),
  run({ args, rootArgs, output }) {
    const [size, ...items] = args.positionals;
    output.json({
      rootArgs,
      size,
      items,
      count: args.count,
      overwrite: args.overwrite,
      tag: args.tag,
      filter: args.filter,
      labels: args.labels,
    });
  },
});
