import { realpathSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { z } from "zod";
import {
  defineCommandWith,
  describeCommandTree,
  explainCommand,
  HackshError,
  renderExplanation,
  runMain,
} from "hacksh";

interface AppData {
  readonly invokedAt: string;
}

class ExampleAppError extends HackshError {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

const defineAppCommand = defineCommandWith<AppData>();

export const rootArgsSchema = z.object({
  profile: z
    .enum(["dev", "staging", "prod"])
    .default("dev")
    .meta({ alias: "p", valueName: "PROFILE", description: "Target profile" }),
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

const typesCommand = defineAppCommand({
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

const metaCommand = defineAppCommand({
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
      description: "Uses derived env (CLI_OPTIONS_META_DERIVED) and config (meta.derived)",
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

const execCommand = defineAppCommand({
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

const logOutputCommand = defineAppCommand({
  description: "Demonstrate structured logger, output methods, paths, and invocation data",
  rootArgs: rootArgsSchema,
  args: z.object({
    format: z
      .enum(["text", "json"])
      .default("text")
      .meta({ alias: "f", valueName: "FORMAT", description: "Output format" }),
  }),
  run({ args, rootArgs, logger, output, paths, data, commandPath }) {
    const log = logger.with({ profile: rootArgs.profile });
    log.step("Collecting invocation summary");
    log.getChild("detail").debug("Invocation data", { invokedAt: data.invokedAt });
    log.info("Resolved config path: {configPath}", { configPath: paths.config });
    log.success("Summary ready");

    const summary = {
      commandPath,
      profile: rootArgs.profile,
      verbose: rootArgs.verbose,
      invokedAt: data.invokedAt,
      paths,
    };

    if (args.format === "json") {
      output.json(summary);
    } else {
      output.println(`profile=${summary.profile} config=${summary.paths.config}`);
    }
  },
});

const errorsCommand = defineAppCommand({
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

const hiddenCommand = defineAppCommand({
  hidden: true,
  description: "Hidden subcommand omitted from parent help but still callable by name",
  run({ output }) {
    output.println("hidden subcommand executed");
  },
});

export const cliOptions = defineAppCommand({
  name: "cli-options",
  version: "1.0.0",
  description: "Showcase hacksh CLI options, metadata, config, exec, logging, and errors",
  args: rootArgsSchema,
  subCommands: {
    types: typesCommand,
    meta: metaCommand,
    exec: execCommand,
    "log-output": logOutputCommand,
    errors: errorsCommand,
    hidden: hiddenCommand,
    explain: defineAppCommand({
      description: "Inspect provenance with explainCommand or dump describeCommandTree",
      args: z.object({
        tree: z
          .boolean()
          .default(false)
          .meta({ description: "Output describeCommandTree(cliOptions) as JSON" }),
      }),
      async run({ args, rawArgs, output }) {
        if (args.tree) {
          output.json(describeCommandTree(cliOptions));
          return;
        }
        const targetArgv = rawArgs.passthrough.length > 0 ? rawArgs.passthrough : ["meta"];
        const explanation = await explainCommand(cliOptions, targetArgv, {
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

if (isMainModule()) {
  await runMain(cliOptions, {
    config: { cwd: exampleDir },
    data: { invokedAt: new Date().toISOString() },
  });
}
