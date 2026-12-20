import type { ConfigValueOrigin, ValidationIssue, ValidationIssueReason } from "@hacksh/errors";

export type { ConfigValueOrigin, ValidationIssue, ValidationIssueReason };

/** Format validation issues as the `Invalid arguments:` block shared by errors and renderers. */
export function formatValidationIssues(issues: readonly ValidationIssue[]): string {
  return `Invalid arguments:\n${issues.map(({ arg, message }) => `  ${arg}: ${message}`).join("\n")}`;
}
