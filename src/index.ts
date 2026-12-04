export { defineCommand, defineCommandWith } from "./command.ts";
export type {
  CommandContext,
  CommandDef,
  DefineCommand,
  ResolvedRootNamedArgs,
} from "./command.ts";
export {
  HackshConfigError,
  HackshError,
  HackshExecError,
  HackshExitError,
  HackshPromptError,
  HackshStdinError,
  HackshUsageError,
  HackshValidationError,
  type ConfigErrorReason,
  type HackshConfigErrorOptions,
  type HackshPromptErrorReason,
  type HackshStdinErrorOptions,
  type StdinErrorReason,
  type StdinIssue,
  type HackshUsageErrorOptions,
  type HackshUsageErrorReason,
  type PromptErrorDetails,
  type PromptKind,
  type HackshIssue,
  type UsageErrorDetails,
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
export type { Stdin, StdinReadOptions } from "./stdin.ts";
export { loadConfig } from "./config.ts";
export type {
  ConfigLayer,
  ConfigLoader,
  ConfigLoaderContext,
  ConfigScope,
  LoadConfigOptions,
  LoadedConfig,
} from "./config.ts";
export { resolveAppPaths } from "./paths.ts";
export type { AppPaths, ResolveAppPathsOptions } from "./paths.ts";
export type { Output } from "./command-output.ts";
export type {
  LogDestination,
  LogDestinationBase,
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
  WaitOptions,
} from "./prompts.ts";
export { parseArgs } from "./parser.ts";
export { runCommand, runMain } from "./run.ts";
export type { OutputOptions, RunCommandOptions, RunMainOptions } from "./run.ts";
export { describeCommandTree, renderUsage, showUsage, summarizeUsage } from "./usage.ts";
export type {
  CommandTreeNode,
  InputValueType,
  ShowUsageOptions,
  UsageArgumentSummary,
  UsageCommandSummary,
  UsageOptionSummary,
  UsageSummary,
} from "./usage.ts";
