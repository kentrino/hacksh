import {
  renderUsage as render,
  describeCommandTree as describeTree,
  summarizeUsage as summarize,
  formatUsage,
  type CommandTreeNode,
  type UsageOptions,
} from "@hacksh/help";
import type { ArgsSchema } from "@hacksh/schema";
import type { Printer, PrintStream, UsageSummary } from "@hacksh/plain-printer";
import type { AnyCommandDef, RootCommandDef } from "./command.ts";
import { withCompletionSupport } from "./completion.ts";
import { createPrettyPrinter } from "./printer-api.ts";

export type { CommandTreeNode, UsageOptions };
export type { InputValueType } from "@hacksh/schema";
export type {
  UsageArgumentSummary,
  UsageBuiltinFlagSummary,
  UsageCommandSummary,
  UsageOptionSummary,
  UsageSummary,
} from "@hacksh/plain-printer";

/**
 * Describe `root` and every nested subcommand.
 * The passed command is the root. `commandPath` is `[]`, and environment names are derived from that command.
 * It validates the root tree like `runCommand` and throws `TypeError` for a broken one.
 * This does not call `run`, does not mutate `root`, and does not reject duplicate environment names.
 */
export function describeCommandTree(
  root: RootCommandDef<ArgsSchema, Record<string, any>, any, any>,
): CommandTreeNode {
  return describeTree(withCompletionSupport(root));
}

/**
 * Build a serializable help summary without retaining command or schema objects.
 * It does not validate the command tree.
 */
export function summarizeUsage(root: AnyCommandDef, options?: UsageOptions): UsageSummary {
  return summarize(withCompletionSupport(root), options);
}

export interface ShowUsageOptions extends UsageOptions {
  /** Defaults to the built-in pretty printer on process stdout and stderr. */
  printer?: Printer;
  stream?: PrintStream;
}

/** Generate usage text without writing to stdout or stderr. It does not validate the command tree. */
export function renderUsage(command: AnyCommandDef, options?: UsageOptions): string {
  return render(withCompletionSupport(command), options);
}

/**
 * Generate a usage event and await its printer.
 * Omit `printer` to print with `createPrettyPrinter()`.
 * It does not validate the command tree, so it accepts a partial tree.
 */
export async function showUsage(command: AnyCommandDef, options?: ShowUsageOptions): Promise<void> {
  const usage = summarizeUsage(command, options);
  const text = formatUsage(usage);
  const printer = options?.printer ?? createPrettyPrinter();
  return printer.print({
    type: "usage",
    usage,
    text,
    stream: options?.stream ?? "stdout",
  });
}
