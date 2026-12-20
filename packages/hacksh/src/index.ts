export { getContext, withContext, type HackshContext } from "./context.ts";
export { defineCommand, defineCommandWith } from "./command.ts";
export type {
  CommandContext,
  CommandDef,
  DefineCommand,
  NamedCommandDef,
  RawArgs,
  ResolvedRootNamedArgs,
  RootCommandDef,
} from "./command.ts";
export {
  HackshError,
  type ConfigErrorReason,
  type ErrorDetailOf,
  type HackshErrorDetail,
  type HackshErrorKind,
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
} from "./errors.ts";
export type {
  AutocompleteOptions,
  ConfirmOptions,
  Exec,
  ExecCommand,
  ExecFailure,
  ExecFailureReason,
  ExecOptions,
  ExecResult,
  ExecReturn,
  ExecSkipped,
  ExecSuccess,
  MultiselectOptions,
  PasswordOptions,
  Prompter,
  SelectOption,
  SelectOptions,
  Stdin,
  StdinReadOptions,
  TextOptions,
  WaitOptions,
} from "@hacksh/runtime";
export { definePipeCommand, definePipeCommandWith, pipe } from "./pipe.ts";
export { checkPipe } from "./pipe-check.ts";
export type {
  DefinePipeCommand,
  PipeCommandContext,
  PipeEnd,
  PipeEnds,
  PipeJson,
  PipeJsonLines,
} from "./pipe.ts";
export { loadConfig } from "@hacksh/config";
export type { ConfigLayer, ConfigScope, LoadConfigOptions, LoadedConfig } from "@hacksh/config";
export { resolveAppPaths } from "@hacksh/config";
export type { AppPaths, ResolveAppPathsOptions } from "@hacksh/config";
export type { Output } from "./command-output.ts";
export type {
  LogDestination,
  LogDirDestination,
  LogFileDestination,
  LogFileFormat,
  LogRunInfo,
} from "@hacksh/logging";
export type { Logger, LogLevel, LogLevelInput } from "@hacksh/logging";
export type { NonInteractiveReason } from "@hacksh/plain-printer";
export { parseArgs } from "./parser.ts";
export type { ParseArgsOptions, ParseArgsResult } from "./parser.ts";
export { renderExplanation } from "@hacksh/parser";
export type {
  CommandExplanation,
  CommandSegmentExplanation,
  ConfigValueOrigin,
  ShadowedValue,
  ValueExplanation,
  ValueSource,
} from "@hacksh/parser";
export { explainCommand, runCommand, runMain } from "./run.ts";
export type {
  ExitCodeCategory,
  ExitCodeOverrides,
  ExplainCommandOptions,
  PrinterSelectionContext,
  PrinterSelector,
  RunCommandOptions,
  RunMainOptions,
} from "./run.ts";
export { describeCommandTree, renderUsage, showUsage, summarizeUsage } from "./usage.ts";
export type {
  CommandTreeNode,
  InputValueType,
  ShowUsageOptions,
  UsageArgumentSummary,
  UsageBuiltinFlagSummary,
  UsageCommandSummary,
  UsageOptions,
  UsageOptionSummary,
  UsageSummary,
} from "./usage.ts";
