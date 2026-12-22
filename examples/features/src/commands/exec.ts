import { defineFeature } from "../feature-command.ts";
import { rootArgsSchema } from "../schema.ts";
import { z } from "zod";

export const execCommand = defineFeature({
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
