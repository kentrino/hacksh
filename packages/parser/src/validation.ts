import type { ConfigValueOrigin, ValidationIssue, ValidationIssueReason } from "@hacksh/errors";
import { formatSuggestionList } from "./suggest.ts";

export type { ConfigValueOrigin, ValidationIssue, ValidationIssueReason };

function formatValidationIssue(issue: ValidationIssue): string {
  const hint =
    issue.suggestions !== undefined && issue.suggestions.length > 0
      ? `. Did you mean ${formatSuggestionList(issue.suggestions)}?`
      : "";
  return `  ${issue.arg}: ${issue.message}${hint}`;
}

/** Format validation issues as the `Invalid arguments:` block shared by errors and renderers. */
export function formatValidationIssues(issues: readonly ValidationIssue[]): string {
  return `Invalid arguments:\n${issues.map(formatValidationIssue).join("\n")}`;
}
