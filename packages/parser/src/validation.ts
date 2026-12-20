import type { $ZodIssue } from "zod/v4/core";
import type { ConfigScope } from "./config.ts";

/** Config file and key that supplied an option value. */
export interface ConfigValueOrigin {
  readonly scope: ConfigScope;
  readonly file: string;
  readonly keyPath: readonly string[];
}

export type ValidationIssueReason =
  | "missing-value"
  | "unexpected-value"
  | "invalid-boolean"
  | "unexpected-argument"
  | "missing-argument"
  | "invalid-value"
  | "invalid-json"
  | "duplicate-option";

/** One validation failure. */
export interface ValidationIssue {
  /** Human-readable label. Use the structured fields to identify the target and origin. */
  readonly arg: string;
  readonly message: string;
  readonly reason: ValidationIssueReason;
  /** Kebab-case option name. Matches `options[].name` from `summarizeUsage`. */
  readonly option?: string;
  /** 1-based position of the argument slot in `summarizeUsage().arguments`. */
  readonly positional?: number;
  /** Environment variable that supplied the value. */
  readonly env?: string;
  /** Config file and key that supplied the value. */
  readonly config?: ConfigValueOrigin;
  /** 1-based index of the invalid element in a repeated option. */
  readonly index?: number;
  /** Zod-specific details outside the stable contract. Omitted from error summaries. */
  readonly zod?: $ZodIssue;
}

/** Format validation issues as the `Invalid arguments:` block shared by errors and renderers. */
export function formatValidationIssues(issues: readonly ValidationIssue[]): string {
  return `Invalid arguments:\n${issues.map(({ arg, message }) => `  ${arg}: ${message}`).join("\n")}`;
}
