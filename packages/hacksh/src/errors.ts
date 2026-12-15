import {
  HackshError,
  summarizeError,
  summarizeErrors,
  summarizeUnexpectedError,
  type ConfigErrorReason,
  type ConfigScope,
  type ConfigValueOrigin,
  type ErrorDetailOf,
  type ExecCommand,
  type ExecFailure,
  type ExecFailureReason,
  type HackshErrorDetail,
  type HackshErrorKind,
  type HackshErrorSummary,
  type HackshErrorSummaryKind,
  type NonInteractiveReason,
  type PipeErrorReason,
  type PromptErrorDetails,
  type PromptErrorReason,
  type PromptKind,
  type StdinErrorReason,
  type StdinIssue,
  type StdinIssueSummary,
  type UsageErrorReason,
  type UsageErrorRoute,
  type ValidationIssue,
  type ValidationIssueReason,
  type ValidationIssueSummary,
} from "@hacksh/errors";
import { formatValidationIssues } from "@hacksh/parser";
import { issuesFromZod } from "@hacksh/runtime";
import type { AnyCommandDef } from "./command.ts";

export {
  formatValidationIssues,
  HackshError,
  issuesFromZod,
  summarizeError,
  summarizeErrors,
  summarizeUnexpectedError,
};
export type {
  ConfigErrorReason,
  ConfigScope,
  ConfigValueOrigin,
  ErrorDetailOf,
  ExecCommand,
  ExecFailure,
  ExecFailureReason,
  HackshErrorDetail,
  HackshErrorKind,
  HackshErrorSummary,
  HackshErrorSummaryKind,
  NonInteractiveReason,
  PipeErrorReason,
  PromptErrorDetails,
  PromptErrorReason,
  PromptKind,
  StdinErrorReason,
  StdinIssue,
  StdinIssueSummary,
  UsageErrorReason,
  UsageErrorRoute,
  ValidationIssue,
  ValidationIssueReason,
  ValidationIssueSummary,
};

const usageCommands = new WeakMap<HackshError, AnyCommandDef>();

export function getUsageCommand(error: HackshError): AnyCommandDef | undefined {
  return usageCommands.get(error);
}

export function setUsageCommand(error: HackshError, command: AnyCommandDef): HackshError {
  usageCommands.set(error, command);
  return error;
}

export function attachUsageCommand(
  error: HackshError,
  command: AnyCommandDef,
  commandPath: readonly string[],
): void {
  const { detail } = error;
  if (detail.kind !== "usage" && detail.kind !== "validation") return;
  const existingCommand = usageCommands.get(error);
  if (existingCommand !== undefined && existingCommand !== command) return;
  // An explicit path already selects the usage to report. Filling `command`
  // with the running command makes the two disagree, and reporting then
  // prints that command as a standalone root.
  if (detail.route !== undefined) return;
  if (existingCommand === undefined) usageCommands.set(error, command);
  if (Object.isExtensible(detail)) {
    detail.route = { commandPath: [...commandPath] };
  }
}
