import {
  HackshExitError,
  HackshPromptError,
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
  if (error instanceof HackshUsageError || error instanceof HackshValidationError) return 2;
  return 1;
}

export async function reportCommandError(error: HackshError, printer: Printer): Promise<void> {
  if (error instanceof HackshExitError && error.message === "") return;
  await printer.print({ type: "error", error: summarizeError(error) });
  if (error instanceof HackshUsageError) {
    await showUsage(error.command, { printer, stream: "stderr" });
  }
}
