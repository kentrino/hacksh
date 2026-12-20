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
} from "./detail.ts";
export { assertExitCode, isExitCode } from "./exit-code.ts";
export { HackshError } from "./hacksh-error.ts";
export {
  summarizeError,
  summarizeErrors,
  summarizeUnexpectedError,
  type HackshErrorSummary,
  type HackshErrorSummaryKind,
} from "./summary.ts";
