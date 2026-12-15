import { defineFeature } from "./feature-command.ts";
import { createPrettyPrinter } from "hacksh/printer";
import { prompts } from "./prompts.ts";
import { stdinCommands, createEventJsonPrinter } from "./stdin.ts";
import { realpathSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { z } from "zod";
import {
  describeCommandTree,
  explainCommand,
  HackshError,
  renderExplanation,
  runMain,
} from "hacksh";

class ExampleAppError extends HackshError {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

const rootArgsSchema = z.object({
  ascii: z
    .boolean()
    .default(false)
    .meta({ description: "Render prompts and spinners with ASCII symbols" }),
  events: z.boolean().default(false).meta({
    description: "Use a custom Printer + eventStream that writes PrintEvent JSON lines",
  }),

  profile: z
    .enum(["dev", "staging", "prod"])
    .default("dev")
    .meta({ alias: "P", valueName: "PROFILE", description: "Target profile" }),
  dryRun: z.boolean().default(false).meta({ alias: "n", description: "Skip side effects in exec" }),
  verbose: z
    .boolean()
    .default(false)
    .meta({
      alias: ["v", "V"],
      env: false,
      config: false,
      description: "Enable verbose mode (replaces -v version shorthand)",
    }),
});

const exampleDir = dirname(fileURLToPath(import.meta.url));

const typesCommand = defineFeature({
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

const metaCommand = defineFeature({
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

const execCommand = defineFeature({
  description: "Demonstrate exec with dryRun, redact, reject: false, and stdout: 'print'",
  rootArgs: rootArgsSchema,
  args: z.object({
    secret: z.string().default("demo-secret").meta({
      secret: true,
      valueName: "SECRET",
      description: "Secret redacted from exec events and errors",
    }),
    streamOutput: z
      .boolean()
      .default(false)
      .meta({ description: "Mirror child stdout through the printer with stdout: 'print'" }),
    allowFail: z
      .boolean()
      .default(false)
      .meta({ description: "Run a failing child with reject: false and inspect the result" }),
  }),
  async run({ args, rootArgs, exec, logger, output }) {
    const script = `console.log("profile=" + process.env.DEMO_PROFILE + " arg=" + process.argv[1])`;
    const result = await exec(process.execPath, ["-e", script, args.secret], {
      dryRun: rootArgs.dryRun,
      redact: [args.secret],
      stdout: args.streamOutput ? "print" : "pipe",
      env: { DEMO_PROFILE: rootArgs.profile },
    });

    if (result.status === "skipped") {
      logger.warn("Skipped external command due to --dry-run");
      output.json({ status: result.status, command: result.command });
      return;
    }

    let failureReason: string | undefined;
    if (args.allowFail) {
      const failed = await exec(process.execPath, ["-e", "process.exit(3)"], {
        reject: false,
      });
      if (failed.status === "failed" && failed.reason === "exit-code") {
        failureReason = `exit-code:${failed.exitCode}`;
        logger.warn("Handled non-zero exit with reject: false ({reason})", {
          reason: failureReason,
        });
      }
    }

    output.json({
      status: result.status,
      redactedArgs: result.command.args,
      stdout: result.stdout,
      failureReason,
    });
  },
});

const logCommand = defineFeature({
  description: "Emit structured log messages",
  rootArgs: rootArgsSchema,
  run({ rootArgs, logger }) {
    const log = logger.with({ profile: rootArgs.profile });
    log.step("Collecting invocation summary");
    log.getChild("detail").debug("Verbose mode", { verbose: rootArgs.verbose });
    log.info("Selected profile {profile}", { profile: rootArgs.profile });
    log.success("Summary ready");
  },
});

const outputCommand = defineFeature({
  description: "Write text or JSON to stdout",
  rootArgs: rootArgsSchema,
  args: z.object({
    format: z
      .enum(["text", "json"])
      .default("text")
      .meta({ alias: "f", valueName: "FORMAT", description: "Output format" }),
  }),
  run({ args, rootArgs, output }) {
    if (args.format === "json") output.json({ profile: rootArgs.profile });
    else output.println(`profile=${rootArgs.profile}`);
  },
});

const errorsCommand = defineFeature({
  description: "Demonstrate HackshError subclasses, detail kinds (usage/exit), and exit codes",
  args: z.object({
    kind: z
      .enum(["app", "usage", "exit", "return-code"])
      .default("app")
      .meta({ alias: "k", valueName: "KIND", description: "Failure mode to trigger" }),
    exitCode: z.coerce
      .number()
      .int()
      .min(0)
      .max(255)
      .default(2)
      .meta({ valueName: "CODE", description: "Exit status for exit or return-code" }),
  }),
  run({ args }) {
    switch (args.kind) {
      case "app":
        throw new ExampleAppError("E_DEMO", "Expected application failure via HackshError");
      case "usage":
        throw new HackshError("Invalid option combination reported with usage", { kind: "usage" });
      case "exit":
        throw new HackshError(`Exited with status ${args.exitCode}`, {
          kind: "exit",
          exitCode: args.exitCode,
        });
      case "return-code":
        return args.exitCode;
    }
  },
});

const hiddenCommand = defineFeature({
  hidden: true,
  description: "Hidden subcommand omitted from parent help but still callable by name",
  run({ output }) {
    output.println("hidden subcommand executed");
  },
});

export const features = defineFeature({
  name: "features",
  version: "1.0.0",
  description: "Try one hacksh feature at a time",
  args: rootArgsSchema,
  subCommands: {
    types: typesCommand,
    meta: metaCommand,
    exec: execCommand,
    ...prompts,
    ...stdinCommands,
    log: logCommand,
    output: outputCommand,
    paths: defineFeature({
      description: "Inspect resolved application paths",
      run({ paths, output }) {
        output.json(paths);
      },
    }),
    data: defineFeature({
      description: "Read typed invocation data",
      run({ data, output }) {
        output.json(data);
      },
    }),
    tree: defineFeature({
      description: "Inspect the command tree",
      run({ output }) {
        output.json(describeCommandTree(features));
      },
    }),
    errors: errorsCommand,
    hidden: hiddenCommand,
    explain: defineFeature({
      description: "Explain argument sources for the command after --",
      async run({ rawArgs, output }) {
        const targetArgv = rawArgs.passthrough.length > 0 ? rawArgs.passthrough : ["meta"];
        const explanation = await explainCommand(features, targetArgv, {
          config: { cwd: exampleDir },
        });
        output.println(renderExplanation(explanation));
      },
    }),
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
      if (rootArgs.ascii) return createPrettyPrinter({ symbols: "ascii" });
      return undefined;
    },
  });
}

if (isMainModule()) await runFeatures();
