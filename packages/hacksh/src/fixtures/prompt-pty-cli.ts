import { defineCommand, runCommand, runMain } from "../index.ts";
import { createPrettyPrinter } from "../printer-api.ts";

const mode = process.argv[2];
const baseline = {
  data: process.stdin.listenerCount("data"),
  error: process.stdin.listenerCount("error"),
  keypress: process.stdin.listenerCount("keypress"),
};

function isRestored(): boolean {
  return (
    process.stdin.isRaw !== true &&
    process.stdin.listenerCount("data") === baseline.data &&
    process.stdin.listenerCount("error") === baseline.error &&
    process.stdin.listenerCount("keypress") === baseline.keypress
  );
}

const abortController = new AbortController();

if (mode === "password-abort") {
  const exitCode = await runCommand(
    defineCommand({
      name: "prompt-pty-probe",
      async run({ prompt }) {
        process.once("SIGUSR2", () => abortController.abort(new Error("signal-abort")));
        const reason = await prompt
          .password({ message: "Abort secret" })
          .then(() => "unexpected")
          .catch((error: { detail?: { reason?: string } }) => error?.detail?.reason ?? "unknown");
        process.stdout.write(
          `PASSWORD_ABORT_RESULT ${JSON.stringify({ reason, restored: isRestored() })}\n`,
        );
      },
    }),
    process.argv.slice(3),
    {
      env: { NO_COLOR: "1" },
      printer: createPrettyPrinter({ color: false }),
      signal: abortController.signal,
    },
  );
  process.exit(exitCode);
}

await runMain(
  defineCommand({
    name: "prompt-pty-probe",
    async run({ logger, prompt }) {
      if (mode === "caught-cancel") {
        await prompt.text({ message: "Caught cancellation" }).catch(() => undefined);
        logger.info("first log after cancellation");
        logger.info("second log after cancellation");
        process.stdout.write(`CAUGHT_RESULT ${JSON.stringify({ restored: isRestored() })}\n`);
        return;
      }
      if (mode === "cancel") {
        await prompt.text({ message: "Cancel me" });
        throw new Error("cancellation unexpectedly returned");
      }
      if (mode === "password-flow") {
        const token = await prompt.password({ message: "API token" });
        const after = await prompt.text({ message: "After secret" });
        process.stdout.write(
          `PASSWORD_RESULT ${JSON.stringify({
            matched: token === "  s3cr3t-paste",
            after,
            restored: isRestored(),
          })}\n`,
        );
        return;
      }
      if (mode === "password-cancel") {
        await prompt.password({ message: "Cancel secret" });
        throw new Error("password cancellation unexpectedly returned");
      }
      if (mode === "multiselect-flow") {
        const packages = await prompt.multiselect({
          message: "Packages",
          options: [{ value: "cli" }, { value: "core" }, { value: "utils" }] as const,
          initialValues: ["core"],
          min: 2,
          max: 2,
        });
        process.stdout.write(
          `MULTISELECT_RESULT ${JSON.stringify({ packages, restored: isRestored() })}\n`,
        );
        return;
      }

      const environment = await prompt.select({
        message: "Environment\nTarget",
        options: [{ value: "staging" }, { value: "production" }] as const,
      });
      const confirmed = await prompt.confirm({ message: "Continue?" });
      const name = await prompt.text({
        message: "Name",
        placeholder: "at least three letters",
        validate: (value) => (value.length < 3 ? "Too short" : undefined),
      });
      process.stdout.write(
        `PROBE_RESULT ${JSON.stringify({ environment, confirmed, name, restored: isRestored() })}\n`,
      );
    },
  }),
  {
    argv: process.argv.slice(3),
    env: { NO_COLOR: "1" },
    printer: createPrettyPrinter({ color: false }),
  },
);
