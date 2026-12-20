import { resolveCommandPath, type AnyCommandDef } from "./command.ts";
import { getUsageCommand, summarizeError, type HackshError } from "./errors.ts";
import type { Printer } from "@hacksh/plain-printer";
import type { ExitCodeOverrides } from "./run.ts";
import { showUsage } from "./usage.ts";

/** Map a `HackshError` to its exit code. `exit` errors and a cancelled prompt ignore `overrides`. */
export function commandErrorExitCode(
  error: HackshError,
  overrides: ExitCodeOverrides = {},
): number {
  const { detail } = error;
  switch (detail.kind) {
    case "exit":
      return detail.exitCode;
    case "prompt":
      return detail.reason === "cancelled" ? 130 : (overrides.error ?? 1);
    case "usage":
    case "validation":
      return overrides.usage ?? 2;
    case "stdin":
      return overrides.stdin ?? (detail.reason === "tty" ? 2 : 1);
    case "pipe":
      return overrides.pipe ?? 1;
    case "config":
    case "exec":
    case "error":
      return overrides.error ?? 1;
    default: {
      const _exhaustive: never = detail;
      return _exhaustive;
    }
  }
}

export async function reportCommandError(
  error: HackshError,
  printer: Printer,
  root: AnyCommandDef,
): Promise<void> {
  const { detail } = error;
  if (detail.kind === "exit" && error.message === "") return;
  await printer.print({ type: "error", error: summarizeError(error) });
  if (
    (detail.kind === "usage" && detail.reason !== "invalid-environment") ||
    detail.kind === "validation"
  ) {
    const associatedCommand = getUsageCommand(error);
    const commandPath = detail.route?.commandPath;
    if (commandPath !== undefined) {
      const { command, unknownToken } = resolveCommandPath(root, commandPath);
      if (
        unknownToken === undefined &&
        (associatedCommand === undefined || command === associatedCommand)
      ) {
        await showUsage(root, { commandPath, printer, stream: "stderr" });
        return;
      }
    }
    if (associatedCommand !== undefined) {
      await showUsage(associatedCommand, { printer, stream: "stderr" });
    }
  }
}
