import {
  HackshExitError,
  HackshPromptError,
  HackshUsageError,
  summarizeError,
  type HackshError,
} from "./errors.ts";
import type { PrintQueue } from "./printer.ts";
import { showUsage } from "./usage.ts";

export function commandErrorExitCode(error: HackshError): number {
  if (error instanceof HackshExitError) return error.exitCode;
  return error instanceof HackshPromptError && error.reason === "cancelled" ? 130 : 1;
}

export async function reportCommandError(error: HackshError, output: PrintQueue): Promise<void> {
  if (error instanceof HackshExitError && error.message === "") return;
  await output.printer.print({ type: "error", error: summarizeError(error) });
  if (error instanceof HackshUsageError) {
    await showUsage(error.command, { printer: output.printer, stream: "stderr" });
  }
}
