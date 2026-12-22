import { defineFeature } from "../feature-command.ts";
import { rootArgsSchema } from "../schema.ts";
import { z } from "zod";

export const metaCommand = defineFeature({
  description: "Demonstrate alias, valueName, env, config, and secret metadata",
  rootArgs: rootArgsSchema,
  args: z.object({
    positionals: z.tuple([
      z.string().optional().meta({
        title: "SECRET_ARG",
        secret: true,
        description: "Optional secret positional (redacted in explain)",
      }),
    ]),
    derived: z.string().default("from-default").meta({
      description: "Uses derived env (FEATURES_META_DERIVED) and config (meta.derived)",
    }),
    customEnv: z.string().optional().meta({
      env: "CUSTOM_META_TOKEN",
      config: "auth.token",
      secret: true,
      valueName: "TOKEN",
      description: "Custom env, dot-path config (auth.token), and secret redaction",
    }),
    cliOnly: z
      .string()
      .optional()
      .meta({
        alias: ["x", "X"],
        env: false,
        config: false,
        valueName: "VALUE",
        description: "Multiple aliases with env and config lookup disabled",
      }),
  }),
  run({ args, rootArgs, output }) {
    const [secretArg] = args.positionals;
    output.json({
      profile: rootArgs.profile,
      derived: args.derived,
      hasCustomEnv: Boolean(args.customEnv),
      hasSecretArg: Boolean(secretArg),
      cliOnly: args.cliOnly,
    });
  },
});
