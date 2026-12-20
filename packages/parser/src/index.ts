export {
  assertRootCommandTree,
  assertValidCommandName,
  BUILTIN_COMPLETION_COMMAND,
  commandAliases,
  describeOptions,
  findSubcommand,
  findSubcommandEntry,
  resolveCommandPath,
  validateCommand,
  type AnyCommandSpec,
  type CommandSpec,
  type MatchedSubcommand,
  type OptionDescriptor,
  type RawArgs,
  type ResolvedRootNamedArgs,
} from "./command.ts";
export {
  assertUniqueConfigKeys,
  lookupConfigValue,
  type ConfigLayer,
  type ConfigScope,
  type LoadedConfig,
} from "./config.ts";
export {
  assertUniqueEnvNames,
  commandEnvPath,
  commandEnvPrefix,
  envEncoding,
  jsonObject,
  optionEnvNames,
  readEnvValue,
  type EnvJsonEncoding,
} from "./environment.ts";
export {
  builtinFlags,
  ownedArgv,
  resolveArgLayers,
  settleCommandArgs,
  tokenizeCommandArgs,
  type ArgLayerResolution,
  type ArgSources,
  type BuiltinFlagSummary,
  type ParseArgsOptions,
  type ParseArgsResult,
  type ParsedCommand,
  type ResolveArgLayersOptions,
  type SettledCommandArgs,
  type TokenizedCommandArgs,
} from "./parser.ts";
export {
  renderExplanation,
  type CommandExplanation,
  type CommandSegmentExplanation,
  type ConfigValueOrigin,
  type ResolvedCandidate,
  type ResolvedField,
  type ShadowedValue,
  type ValueExplanation,
  type ValueSource,
} from "./provenance.ts";
export { assertValidEnvPrefix, runtimeEnvNames, type RuntimeEnvNames } from "./runtime-env.ts";
export {
  formatSuggestionList,
  optimalStringAlignmentDistance,
  rankSuggestions,
  suggestCommands,
  suggestLongOptions,
  type SuggestionCandidate,
} from "./suggest.ts";
export {
  formatValidationIssues,
  type ValidationIssue,
  type ValidationIssueReason,
} from "./validation.ts";
export * from "./route.ts";
