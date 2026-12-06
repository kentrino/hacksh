import { parseArgs as parseNodeArgs } from "node:util";
import { safeParseAsync, type $ZodIssue, type output } from "zod/v4/core";
import type { AnyCommandDef, CommandDef } from "./command.ts";
import { assertUniqueEnvNames, optionEnvNames, readEnvValue } from "./environment.ts";
import { HackshValidationError, type HackshIssue, type ValidationIssueReason } from "./errors.ts";
import { aliasList, kebabCase } from "./options.ts";
import {
  POSITIONALS_KEY,
  readArgInfo,
  readPositionals,
  schemaShape,
  type ArgsSchema,
  type Positionals,
} from "./schema.ts";

export interface ParsedCommand<S extends ArgsSchema> {
  args: output<S>;
  passthrough: string[];
  extraArgs: string[];
}

interface OptionDefinition {
  readonly key: string;
  readonly kebabName: string;
  readonly takesValue: boolean;
}

interface OptionModel {
  readonly definitions: Map<string, OptionDefinition>;
  readonly parserOptions: Record<string, { type: "string" | "boolean"; short?: string }>;
  readonly aliases: Set<string>;
}

interface KnownOptionToken {
  readonly kind: "known-option";
  readonly index: number;
  readonly definition: OptionDefinition;
  readonly value: string | boolean;
}

interface UnknownOptionToken {
  readonly kind: "unknown-option";
  readonly index: number;
  readonly value: string;
}

interface PositionalToken {
  readonly kind: "positional";
  readonly index: number;
  readonly value: string;
}

type CommandToken = KnownOptionToken | UnknownOptionToken | PositionalToken;

export interface TokenizedCommandArgs {
  readonly tokens: readonly CommandToken[];
  readonly passthrough: string[];
  readonly issues: readonly IndexedIssue[];
  readonly help: boolean;
  readonly helpIndex: number | undefined;
  readonly version: boolean;
  readonly versionIndex: number | undefined;
}

interface IndexedIssue {
  readonly index: number;
  readonly issue: HackshIssue;
}

function optionModel(command: AnyCommandDef): OptionModel {
  const definitions = new Map<string, OptionDefinition>();
  const parserOptions: OptionModel["parserOptions"] = {};
  const allAliases = new Set<string>();

  if (command.args) {
    for (const [key, schema] of Object.entries(schemaShape(command.args))) {
      if (key === POSITIONALS_KEY) continue;
      const info = readArgInfo(schema);
      const aliases = info.alias === undefined ? [] : aliasList(info.alias);
      const definition: OptionDefinition = {
        key,
        kebabName: kebabCase(key),
        takesValue: info.takesValue,
      };
      const type = definition.takesValue ? "string" : "boolean";
      for (const name of new Set([key, definition.kebabName])) {
        definitions.set(name, definition);
        parserOptions[name] = { type };
      }
      for (const alias of aliases) {
        allAliases.add(alias);
        definitions.set(alias, definition);
        parserOptions[alias] = { type, short: alias };
      }
    }
  }
  return { definitions, parserOptions, aliases: allAliases };
}

function commandPositionals(command: AnyCommandDef): Positionals | undefined {
  return command.args ? readPositionals(schemaShape(command.args)) : undefined;
}

function displayName(command: AnyCommandDef, path: readonly PropertyKey[]): string {
  const [first, index] = path;
  if (typeof first !== "string") return "arguments";
  if (first !== POSITIONALS_KEY) return `--${kebabCase(first)}`;
  const positionals = commandPositionals(command);
  if (!positionals || typeof index !== "number") return "arguments";
  const item = positionals.items[index];
  if (item) return `<${item.label}>`;
  return positionals.rest ? `<${positionals.rest.label}...>` : "arguments";
}

export function tokenizeCommandArgs(
  command: AnyCommandDef,
  rawArgs: readonly string[],
): TokenizedCommandArgs {
  const model = optionModel(command);
  const separator = rawArgs.indexOf("--");
  const beforeSeparator = separator === -1 ? [...rawArgs] : rawArgs.slice(0, separator);
  const passthrough = separator === -1 ? [] : rawArgs.slice(separator + 1);
  const negativeIndexes = new Set<number>();
  const valuedNegativeIndexes = new Set<number>();
  const issues: IndexedIssue[] = [];
  let recordedMissingValue = false;
  const parserArgs = beforeSeparator.map((raw, index) => {
    if (!raw.startsWith("--no-")) return raw;
    const equals = raw.indexOf("=");
    const name = raw.slice(5, equals === -1 ? undefined : equals);
    const definition = model.definitions.get(name);
    if (!definition || definition.takesValue) return raw;
    negativeIndexes.add(index);
    if (equals !== -1) {
      valuedNegativeIndexes.add(index);
      return `--${definition.key}${raw.slice(equals)}`;
    }
    return `--${definition.key}`;
  });

  const parsed = parseNodeArgs({
    args: parserArgs,
    options: model.parserOptions,
    allowPositionals: true,
    strict: false,
    tokens: true,
  });
  const tokens: CommandToken[] = [];
  const unknownIndexes = new Set<number>();
  let help = false;
  let helpIndex: number | undefined;
  let version = false;
  let versionIndex: number | undefined;
  for (const token of parsed.tokens) {
    if (token.kind === "positional") {
      tokens.push({ kind: "positional", index: token.index, value: token.value });
      continue;
    }
    if (token.kind !== "option") continue;
    const isHelp =
      token.rawName === "--help" || (token.rawName === "-h" && !model.aliases.has("h"));
    const isVersion =
      token.rawName === "--version" || (token.rawName === "-v" && !model.aliases.has("v"));
    if (isHelp) {
      help = true;
      helpIndex ??= token.index;
    }
    if (isVersion) {
      version = true;
      versionIndex ??= token.index;
    }
    const definition = model.definitions.get(token.name);
    if (definition) {
      if (
        definition.takesValue &&
        (token.value === undefined ||
          (!token.inlineValue && token.value.startsWith("-") && token.value !== "-"))
      ) {
        if (!recordedMissingValue) {
          issues.push({
            index: token.index,
            issue: {
              arg: `--${definition.kebabName}`,
              message: "requires a value",
              reason: "missing-value",
              option: definition.kebabName,
            },
          });
          recordedMissingValue = true;
        }
      }
      let value: string | boolean = token.value ?? true;
      if (!definition.takesValue) {
        if (valuedNegativeIndexes.has(token.index)) {
          const rawName = beforeSeparator[token.index]!.split("=", 1)[0]!;
          issues.push({
            index: token.index,
            issue: {
              arg: rawName,
              message: "does not accept a value",
              reason: "unexpected-value",
              option: definition.kebabName,
            },
          });
          value = false;
        } else if (negativeIndexes.has(token.index)) {
          value = false;
        } else if (token.inlineValue) {
          if (token.value === "true") value = true;
          else if (token.value === "false") value = false;
          else {
            issues.push({
              index: token.index,
              issue: {
                arg: token.rawName,
                message: "expects true or false",
                reason: "invalid-boolean",
                option: definition.kebabName,
              },
            });
          }
        }
      }
      tokens.push({
        kind: "known-option",
        index: token.index,
        definition,
        value: definition.takesValue ? (token.value ?? "") : value,
      });
    } else if (!unknownIndexes.has(token.index)) {
      unknownIndexes.add(token.index);
      tokens.push({
        kind: "unknown-option",
        index: token.index,
        value: beforeSeparator[token.index]!,
      });
    }
  }

  return {
    tokens,
    passthrough,
    issues,
    help,
    helpIndex,
    version,
    versionIndex,
  };
}

export function tokenizedBefore(
  tokenized: TokenizedCommandArgs,
  endIndex: number,
): TokenizedCommandArgs {
  const help = tokenized.helpIndex !== undefined && tokenized.helpIndex < endIndex;
  const version = tokenized.versionIndex !== undefined && tokenized.versionIndex < endIndex;
  return {
    tokens: tokenized.tokens.filter((token) => token.index < endIndex),
    passthrough: [],
    issues: tokenized.issues.filter(({ index }) => index < endIndex),
    help,
    helpIndex: help ? tokenized.helpIndex : undefined,
    version,
    versionIndex: version ? tokenized.versionIndex : undefined,
  };
}

function positionalIndex(command: AnyCommandDef, path: readonly PropertyKey[]): number | undefined {
  if (path[0] !== POSITIONALS_KEY || typeof path[1] !== "number") return undefined;
  const positionals = commandPositionals(command);
  if (!positionals) return undefined;
  if (positionals.rest) return Math.min(path[1], positionals.items.length);
  if (path[1] < positionals.items.length) return path[1];
  return undefined;
}

function zodReason(
  issue: $ZodIssue,
  input: Readonly<Record<string, unknown>>,
  positionalCount: number,
): ValidationIssueReason {
  const key = issue.path[0];
  if (typeof key === "string" && key !== POSITIONALS_KEY && !Object.hasOwn(input, key)) {
    return "missing-argument";
  }
  if (
    key === POSITIONALS_KEY &&
    typeof issue.path[1] === "number" &&
    issue.path[1] >= positionalCount
  ) {
    return "missing-argument";
  }
  return "invalid-value";
}

function requiredItemCount(positionals: Positionals): number {
  const optionalAt = positionals.items.findIndex((item) => !readArgInfo(item.schema).required);
  return optionalAt === -1 ? positionals.items.length : optionalAt;
}

/** A rest-less tuple that is short reports one array-level `too_small`, with no index. */
function missingFixedTuple(
  command: AnyCommandDef,
  issue: $ZodIssue,
  positionalCount: number,
): HackshIssue[] | undefined {
  if (issue.code !== "too_small" || issue.path.length !== 1 || issue.path[0] !== POSITIONALS_KEY) {
    return undefined;
  }
  const positionals = commandPositionals(command);
  if (!positionals || positionals.rest) return undefined;
  const requiredCount = requiredItemCount(positionals);
  if (positionalCount >= requiredCount) return undefined;
  const missing: HackshIssue[] = [];
  for (let index = positionalCount; index < requiredCount; index++) {
    missing.push({
      arg: displayName(command, [POSITIONALS_KEY, index]),
      message: issue.message,
      reason: "missing-argument",
      positional: index,
      issue,
    });
  }
  return missing;
}

function zodIssues(
  command: AnyCommandDef,
  issues: readonly $ZodIssue[],
  envSources: ReadonlyMap<string, string>,
  input: Readonly<Record<string, unknown>>,
): HackshIssue[] {
  const positionals = input[POSITIONALS_KEY];
  const positionalCount = Array.isArray(positionals) ? positionals.length : 0;
  return issues.flatMap((issue) => {
    const missing = missingFixedTuple(command, issue, positionalCount);
    if (missing) return missing;
    const key = issue.path[0];
    const envName = typeof key === "string" ? envSources.get(key) : undefined;
    const option = typeof key === "string" && key !== POSITIONALS_KEY ? kebabCase(key) : undefined;
    const positional = positionalIndex(command, issue.path);
    return [
      {
        arg: envName ?? displayName(command, issue.path),
        message: issue.message,
        reason: zodReason(issue, input, positionalCount),
        ...(option === undefined ? {} : { option }),
        ...(positional === undefined ? {} : { positional }),
        ...(envName === undefined ? {} : { env: envName }),
        issue,
      },
    ];
  });
}

function unexpectedArgumentIssue(arg: string): HackshIssue {
  const visible = arg.startsWith("--") ? (arg.split("=", 1)[0] ?? arg) : arg;
  return { arg: visible, message: "unexpected argument", reason: "unexpected-argument" };
}

function invalidArguments(
  command: AnyCommandDef,
  issues: readonly HackshIssue[],
  commandPath: readonly string[] | undefined,
): HackshValidationError {
  return new HackshValidationError(
    command,
    issues,
    commandPath === undefined ? undefined : { commandPath },
  );
}

export async function parseCommandArgs<S extends ArgsSchema>(
  command: CommandDef<S, Record<string, AnyCommandDef>, any>,
  rawArgs: string[],
  tokenized: TokenizedCommandArgs = tokenizeCommandArgs(command, rawArgs),
  env?: Readonly<Record<string, string | undefined>>,
  envPath?: readonly string[],
  commandPath?: readonly string[],
): Promise<ParsedCommand<S>> {
  if (tokenized.issues.length > 0) {
    throw invalidArguments(
      command,
      tokenized.issues.map(({ issue }) => issue),
      commandPath,
    );
  }

  const input: Record<string, string | boolean | string[] | undefined> = {};
  const positionals = commandPositionals(command);
  const positionalValues: string[] = [];
  if (positionals) input[POSITIONALS_KEY] = positionalValues;
  const extraArgs: string[] = [];
  for (const token of tokenized.tokens) {
    if (token.kind === "known-option") input[token.definition.key] = token.value;
    else if (token.kind === "unknown-option") extraArgs.push(token.value);
    else if (
      positionals &&
      (positionals.rest || positionalValues.length < positionals.items.length)
    ) {
      positionalValues.push(token.value);
    } else extraArgs.push(token.value);
  }

  if (!command.allowUnknownArgs && extraArgs.length > 0) {
    throw invalidArguments(command, extraArgs.map(unexpectedArgumentIssue), commandPath);
  }

  const envSources = new Map<string, string>();
  if (env && command.args) {
    const shape = schemaShape(command.args);
    const envIssues: HackshIssue[] = [];
    for (const [key, envName] of optionEnvNames(command, envPath)) {
      if (input[key] !== undefined) continue;
      const value = readEnvValue(env, envName);
      if (value === undefined) continue;
      if (readArgInfo(shape[key]!).takesValue) {
        input[key] = value;
      } else if (value === "true" || value === "false") {
        input[key] = value === "true";
      } else {
        envIssues.push({
          arg: envName,
          message: "expects true or false",
          reason: "invalid-boolean",
          option: kebabCase(key),
          env: envName,
        });
        continue;
      }
      envSources.set(key, envName);
    }
    if (envIssues.length > 0) throw invalidArguments(command, envIssues, commandPath);
  }

  if (!command.args)
    return { args: input as output<S>, passthrough: tokenized.passthrough, extraArgs };
  const result = await safeParseAsync(command.args, input);
  if (!result.success) {
    throw invalidArguments(
      command,
      zodIssues(command, result.error.issues, envSources, input),
      commandPath,
    );
  }
  return { args: result.data, passthrough: tokenized.passthrough, extraArgs };
}

/**
 * Parse and validate one command segment without routing, builtin handling, or output.
 * Environment variables are read only when `options.env` is provided.
 */
export async function parseArgs<S extends ArgsSchema>(
  command: CommandDef<S, Record<string, AnyCommandDef>, any>,
  argv: string[],
  options?: { readonly env?: Readonly<Record<string, string | undefined>> },
): Promise<output<S>> {
  const envPath = command.name ? [command.name] : undefined;
  if (options?.env !== undefined) {
    assertUniqueEnvNames([{ command, path: envPath }], { reserveRuntimeEnv: false });
  }
  return (
    await parseCommandArgs(command, argv, tokenizeCommandArgs(command, argv), options?.env, envPath)
  ).args;
}
