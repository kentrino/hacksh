import { resolveCommandPath, type AnyCommandDef } from "./command.ts";
import {
  HackshExitError,
  HackshPipeError,
  HackshPromptError,
  HackshStdinError,
  HackshUsageError,
  HackshValidationError,
  summarizeError,
  type HackshError,
} from "./errors.ts";
import type { Printer } from "@hacksh/printer";
import type { ExitCodeOverrides } from "./run.ts";
import { showUsage } from "./usage.ts";

/** Map a `HackshError` to its exit code. `HackshExitError` and a cancelled prompt ignore `overrides`. */
export function commandErrorExitCode(
  error: HackshError,
  overrides: ExitCodeOverrides = {},
): number {
  if (error instanceof HackshExitError) return error.exitCode;
  if (error instanceof HackshPromptError && error.reason === "cancelled") return 130;
  if (error instanceof HackshUsageError || error instanceof HackshValidationError) {
    return overrides.usage ?? 2;
  }
  if (error instanceof HackshStdinError) {
    return overrides.stdin ?? (error.reason === "tty" ? 2 : 1);
  }
  if (error instanceof HackshPipeError) return overrides.pipe ?? 1;
  return overrides.error ?? 1;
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
