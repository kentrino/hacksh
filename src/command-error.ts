import { resolveCommandPath, type AnyCommandDef } from "./command.ts";
import {
  HackshExitError,
  HackshPromptError,
  HackshStdinError,
  HackshUsageError,
  HackshValidationError,
  summarizeError,
  type HackshError,
} from "./errors.ts";
import type { Printer } from "./printer.ts";
import { showUsage } from "./usage.ts";

export function commandErrorExitCode(error: HackshError): number {
  if (error instanceof HackshExitError) return error.exitCode;
  if (error instanceof HackshPromptError && error.reason === "cancelled") return 130;
  if (error instanceof HackshStdinError && error.reason === "tty") return 2;
  if (error instanceof HackshUsageError || error instanceof HackshValidationError) return 2;
  return 1;
}

export async function reportCommandError(
  error: HackshError,
  printer: Printer,
  root: AnyCommandDef,
): Promise<void> {
  if (error instanceof HackshExitError && error.message === "") return;
  await printer.print({ type: "error", error: summarizeError(error) });
  if (error instanceof HackshUsageError && error.reason !== "invalid-environment") {
    const commandPath = error.route?.commandPath;
    if (commandPath !== undefined) {
      const { command, unknownToken } = resolveCommandPath(root, commandPath);
      if (
        unknownToken === undefined &&
        (error.command === undefined || command === error.command)
      ) {
        await showUsage(root, { commandPath, printer, stream: "stderr" });
        return;
      }
    }
    if (error.command !== undefined) {
      await showUsage(error.command, { printer, stream: "stderr" });
    }
  }
}
