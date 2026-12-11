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
  HackshConfigError,
  HackshError,
  HackshExecError,
  HackshExitError,
  HackshPipeError,
  HackshPromptError,
  HackshStdinError,
  HackshUsageError,
  HackshValidationError,
  type ConfigErrorReason,
  type HackshConfigErrorOptions,
  type HackshExecErrorOptions,
  type HackshPipeErrorOptions,
  type PipeErrorReason,
  type HackshPromptErrorOptions,
  type PromptErrorReason,
  type HackshStdinErrorOptions,
  type StdinErrorReason,
  type StdinIssue,
  type StdinIssueSummary,
  type HackshUsageErrorOptions,
  type UsageErrorReason,
  type HackshValidationErrorOptions,
  type PromptErrorDetails,
  type PromptKind,
  type UsageErrorRoute,
  type ValidationIssue,
  type ValidationIssueReason,
} from "./errors.ts";
export type {
  Exec,
  ExecCommand,
  ExecFailure,
  ExecFailureReason,
  ExecOptions,
  ExecResult,
  ExecReturn,
  ExecSkipped,
  ExecSuccess,
} from "./exec.ts";
export { definePipeCommand, definePipeCommandWith, pipe } from "./pipe.ts";
export { checkPipe } from "./pipe-check.ts";
export type {
  PipeCheckResult,
  PipeIncompatibleReason,
  PipeIndeterminateReason,
} from "./pipe-check.ts";
export type {
  DefinePipeCommand,
  PipeCommandContext,
  PipeEnd,
  PipeJson,
  PipeJsonLines,
} from "./pipe.ts";
export type { Stdin, StdinReadOptions } from "./stdin.ts";
export { loadConfig } from "./config.ts";
export type { ConfigLayer, ConfigScope, LoadConfigOptions, LoadedConfig } from "./config.ts";
export { resolveAppPaths } from "./paths.ts";
export type { AppPaths, ResolveAppPathsOptions } from "./paths.ts";
export type { Output } from "./command-output.ts";
export type {
  LogDestination,
  LogDirDestination,
  LogFileDestination,
  LogFileFormat,
  LogRunInfo,
} from "./log-file.ts";
export type { Logger, LogLevel } from "./logger.ts";
export type {
  AutocompleteOptions,
  ConfirmOptions,
  Prompter,
  SelectOption,
  SelectOptions,
  TextOptions,
} from "./prompts.ts";
export type { WaitOptions } from "./wait.ts";
export type { NonInteractiveReason } from "./printer.ts";
export { parseArgs } from "./parser.ts";
export type { ParseArgsOptions, ParseArgsResult } from "./parser.ts";
export { renderExplanation } from "./provenance.ts";
export type {
  CommandExplanation,
  CommandSegmentExplanation,
  ConfigValueOrigin,
  ShadowedValue,
  ValueExplanation,
  ValueSource,
} from "./provenance.ts";
export { explainCommand, runCommand, runMain } from "./run.ts";
export type {
  ExitCodeCategory,
  ExitCodeOverrides,
  ExplainCommandOptions,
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
