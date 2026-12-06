import { parseArgs as parseNodeArgs } from "node:util";
import { safeParseAsync, type $ZodIssue, type output } from "zod/v4/core";
import type { AnyCommandDef, CommandDef } from "./command.ts";
import {
  assertUniqueConfigKeys,
  lookupConfigValue,
  type ConfigScope,
  type LoadedConfig,
} from "./config.ts";
import { assertUniqueEnvNames, optionEnvNames, readEnvValue } from "./environment.ts";
import { HackshValidationError, type HackshIssue, type ValidationIssueReason } from "./errors.ts";
import { aliasList, kebabCase } from "./options.ts";
import {
  namedOptionForm,
  optionConfigKey,
  POSITIONALS_KEY,
  readArgInfo,
  readPositionals,
  schemaShape,
  type ArgsSchema,
  type NamedOptionForm,
  type Positionals,
} from "./schema.ts";

type ValueSource =
  | { readonly kind: "cli"; readonly flag: string }
  | { readonly kind: "env"; readonly name: string }
  | {
      readonly kind: "config";
      readonly scope: ConfigScope;
      readonly file: string;
      readonly keyPath: readonly string[];
    }
  | { readonly kind: "default" };

export interface ParsedCommand<S extends ArgsSchema> {
  args: output<S>;
  passthrough: string[];
  extraArgs: string[];
}

interface OptionDefinition {
  readonly key: string;
  readonly kebabName: string;
  readonly takesValue: boolean;
  readonly form: NamedOptionForm;
}

interface OptionModel {
  readonly definitions: Map<string, OptionDefinition>;
  readonly parserOptions: Record<string, { type: "string" | "boolean"; short?: string }>;
  readonly aliases: Set<string>;
}

interface KnownOptionToken {
  readonly kind: "known-option";
  readonly index: number;
  readonly span: number;
  /** Ancestor index passed to `tokenizeCommandArgs`. Absent when the current command owns the option. */
  readonly owner: number | undefined;
  readonly definition: OptionDefinition;
  readonly value: string | boolean;
  /** Flag text from the tokenizer, such as `-V` or `--name`, without a separate value. */
  readonly rawName: string;
  readonly inlineValue: boolean;
}

interface UnknownOptionToken {
  readonly kind: "unknown-option";
  readonly index: number;
  readonly span: number;
  /** Original argv element. Several unknown shorts in one element stay one value. */
  readonly value: string;
  /** Each unknown flag in that element, in order. `-xy` is `["-x", "-y"]`. */
  readonly rawNames: readonly string[];
}

interface PositionalToken {
  readonly kind: "positional";
  readonly index: number;
  readonly span: number;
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
        form: namedOptionForm(schema) ?? "single",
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

function modelWithAncestors(
  command: AnyCommandDef,
  ancestors: readonly AnyCommandDef[],
): OptionModel & { readonly owners: ReadonlyMap<string, number> } {
  const self = optionModel(command);
  const definitions = new Map(self.definitions);
  const parserOptions = { ...self.parserOptions };
  const aliases = new Set(self.aliases);
  const owners = new Map<string, number>();
  ancestors.forEach((ancestor, owner) => {
    const model = optionModel(ancestor);
    for (const [key, definition] of model.definitions) {
      if (definitions.has(key)) continue;
      definitions.set(key, definition);
      owners.set(key, owner);
    }
    for (const [name, option] of Object.entries(model.parserOptions)) {
      if (parserOptions[name] === undefined) parserOptions[name] = option;
    }
    for (const alias of model.aliases) aliases.add(alias);
  });
  return { definitions, parserOptions, aliases, owners };
}

function optionSpan(
  args: readonly string[],
  index: number,
  takesValue: boolean,
  inlineValue: boolean | undefined,
  value: string | undefined,
): number {
  if (!takesValue || inlineValue) return 1;
  const next = args[index + 1];
  if (next === undefined || value === undefined) return 1;
  if (value.startsWith("-") && value !== "-") return 1;
  return 2;
}

function commandPositionals(command: AnyCommandDef): Positionals | undefined {
  return command.args ? readPositionals(schemaShape(command.args)) : undefined;
}

function ordinal(index: number): string {
  const value = index + 1;
  const mod100 = value % 100;
  const mod10 = value % 10;
  const suffix =
    mod100 >= 11 && mod100 <= 13
      ? "th"
      : mod10 === 1
        ? "st"
        : mod10 === 2
          ? "nd"
          : mod10 === 3
            ? "rd"
            : "th";
  return `${value}${suffix}`;
}

function optionArg(kebabName: string, index?: number): string {
  const name = `--${kebabName}`;
  return index === undefined ? name : `${name} (${ordinal(index)} value)`;
}

function jsonObject(raw: string): object | undefined {
  try {
    const value: unknown = JSON.parse(raw);
    if (typeof value === "object" && value !== null && !Array.isArray(value)) return value;
  } catch {
    return undefined;
  }
  return undefined;
}

function jsonObjectIssue(kebabName: string): HackshIssue {
  return {
    arg: optionArg(kebabName),
    message: "expects a JSON object",
    reason: "invalid-json",
    option: kebabName,
  };
}

function displayName(command: AnyCommandDef, path: readonly PropertyKey[]): string {
  const [first, index] = path;
  if (typeof first !== "string") return "arguments";
  if (first !== POSITIONALS_KEY) {
    return optionArg(kebabCase(first), typeof index === "number" ? index : undefined);
  }
  const positionals = commandPositionals(command);
  if (!positionals || typeof index !== "number") return "arguments";
  const item = positionals.items[index];
  if (item) return `<${item.label}>`;
  return positionals.rest ? `<${positionals.rest.label}...>` : "arguments";
}

export function tokenizeCommandArgs(
  command: AnyCommandDef,
  rawArgs: readonly string[],
  ancestors: readonly AnyCommandDef[] = [],
): TokenizedCommandArgs {
  const model = modelWithAncestors(command, ancestors);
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
  const unknownNames = new Map<number, string[]>();
  let help = false;
  let helpIndex: number | undefined;
  let version = false;
  let versionIndex: number | undefined;
  for (const token of parsed.tokens) {
    if (token.kind === "positional") {
      tokens.push({ kind: "positional", index: token.index, span: 1, value: token.value });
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
      const parsedValue = definition.takesValue ? (token.value ?? "") : value;
      tokens.push({
        kind: "known-option",
        index: token.index,
        span: optionSpan(
          beforeSeparator,
          token.index,
          definition.takesValue,
          token.inlineValue,
          definition.takesValue ? token.value : undefined,
        ),
        owner: model.owners.get(token.name),
        definition,
        value: parsedValue,
        rawName: token.rawName,
        inlineValue: token.inlineValue === true,
      });
    } else {
      const names = unknownNames.get(token.index);
      if (names !== undefined) {
        names.push(token.rawName);
      } else {
        const rawNames = [token.rawName];
        unknownNames.set(token.index, rawNames);
        tokens.push({
          kind: "unknown-option",
          index: token.index,
          span: 1,
          value: beforeSeparator[token.index]!,
          rawNames,
        });
      }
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

function tokenOwner(token: CommandToken): number | undefined {
  return token.kind === "known-option" ? token.owner : undefined;
}

function isOptionToken(token: CommandToken): token is KnownOptionToken | UnknownOptionToken {
  return token.kind !== "positional";
}

function sameOwner(group: readonly CommandToken[]): boolean {
  const owner = tokenOwner(group[0]!);
  return group.every((token) => tokenOwner(token) === owner);
}

function inlineClusterValue(token: KnownOptionToken): string | undefined {
  if (!token.definition.takesValue || !token.inlineValue) return undefined;
  return typeof token.value === "string" ? token.value : "";
}

function clusterPieces(
  token: KnownOptionToken | UnknownOptionToken,
  rawArgs: readonly string[],
): string[] {
  if (token.kind === "unknown-option") return [...token.rawNames];
  const attached = inlineClusterValue(token);
  if (attached !== undefined) {
    const flag = token.rawName.startsWith("--")
      ? `${token.rawName}=${attached}`
      : `${token.rawName}${attached}`;
    return [flag];
  }
  if (!token.definition.takesValue || token.span === 1) return [token.rawName];
  return [token.rawName, rawArgs[token.index + 1]!];
}

/** Argv elements owned by `owner`. `undefined` keeps the command currently being tokenized. */
export function ownedArgv(
  rawArgs: readonly string[],
  tokenized: TokenizedCommandArgs,
  owner: number | undefined,
): string[] {
  const covered = new Set<number>();
  for (const token of tokenized.tokens) {
    if (token.kind !== "known-option") continue;
    for (let index = token.index; index < token.index + token.span; index++) covered.add(index);
  }
  const pieces: string[] = [];
  const emitted = new Set<number>();
  for (const token of tokenized.tokens) {
    if (emitted.has(token.index)) continue;
    const group = tokenized.tokens.filter((item) => item.index === token.index);
    const clustered = group.length > 1 && group.every(isOptionToken) && !sameOwner(group);
    if (clustered) {
      for (const item of group) {
        if (tokenOwner(item) !== owner) continue;
        pieces.push(...clusterPieces(item, rawArgs));
        for (let index = item.index + 1; index < item.index + item.span; index++) {
          emitted.add(index);
        }
      }
      emitted.add(token.index);
      continue;
    }
    if (tokenOwner(token) !== owner) continue;
    if (token.kind !== "known-option" && covered.has(token.index)) continue;
    for (let index = token.index; index < token.index + token.span; index++) emitted.add(index);
    pieces.push(...rawArgs.slice(token.index, token.index + token.span));
  }
  return pieces;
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

function sourceLabel(source: ValueSource | undefined): { arg?: string; env?: string } {
  if (source?.kind === "env") return { arg: source.name, env: source.name };
  if (source?.kind === "config") return { arg: `${source.file}:${source.keyPath.join(".")}` };
  return {};
}

function zodIssues(
  command: AnyCommandDef,
  issues: readonly $ZodIssue[],
  valueSources: ReadonlyMap<string, readonly ValueSource[]>,
  input: Readonly<Record<string, unknown>>,
): HackshIssue[] {
  const positionals = input[POSITIONALS_KEY];
  const positionalCount = Array.isArray(positionals) ? positionals.length : 0;
  return issues.flatMap((issue) => {
    const missing = missingFixedTuple(command, issue, positionalCount);
    if (missing) return missing;
    const key = issue.path[0];
    const source = typeof key === "string" ? valueSources.get(key)?.[0] : undefined;
    const labeled = sourceLabel(source);
    const option = typeof key === "string" && key !== POSITIONALS_KEY ? kebabCase(key) : undefined;
    const positional = positionalIndex(command, issue.path);
    return [
      {
        arg: labeled.arg ?? displayName(command, issue.path),
        message: issue.message,
        reason: zodReason(issue, input, positionalCount),
        ...(option === undefined ? {} : { option }),
        ...(positional === undefined ? {} : { positional }),
        ...(labeled.env === undefined ? {} : { env: labeled.env }),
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
  config?: LoadedConfig,
): Promise<ParsedCommand<S>> {
  if (tokenized.issues.length > 0) {
    throw invalidArguments(
      command,
      tokenized.issues.map(({ issue }) => issue),
      commandPath,
    );
  }

  const input: Record<string, unknown> = {};
  const positionals = commandPositionals(command);
  const positionalValues: string[] = [];
  if (positionals) input[POSITIONALS_KEY] = positionalValues;
  const extraArgs: string[] = [];
  const repeated = new Map<string, string[]>();
  const jsonSeen = new Set<string>();
  const duplicated = new Set<string>();
  const structuredIssues: HackshIssue[] = [];
  for (const token of tokenized.tokens) {
    if (token.kind === "known-option") {
      const { key, kebabName, form } = token.definition;
      if (form === "single") {
        input[key] = token.value;
      } else if (form === "repeatable") {
        const values = repeated.get(key) ?? [];
        repeated.set(key, values);
        input[key] = values;
        const raw = typeof token.value === "string" ? token.value : "";
        values.push(raw);
      } else if (jsonSeen.has(key)) {
        if (!duplicated.has(key)) {
          duplicated.add(key);
          structuredIssues.push({
            arg: optionArg(kebabName),
            message: "cannot be specified more than once",
            reason: "duplicate-option",
            option: kebabName,
          });
        }
      } else {
        jsonSeen.add(key);
        const raw = typeof token.value === "string" ? token.value : "";
        const parsed = jsonObject(raw);
        if (parsed === undefined) structuredIssues.push(jsonObjectIssue(kebabName));
        else input[key] = parsed;
      }
    } else if (token.kind === "unknown-option") extraArgs.push(token.value);
    else if (
      positionals &&
      (positionals.rest || positionalValues.length < positionals.items.length)
    ) {
      positionalValues.push(token.value);
    } else extraArgs.push(token.value);
  }

  if (structuredIssues.length > 0) {
    throw invalidArguments(command, structuredIssues, commandPath);
  }

  if (!command.allowUnknownArgs && extraArgs.length > 0) {
    throw invalidArguments(command, extraArgs.map(unexpectedArgumentIssue), commandPath);
  }

  const valueSources = new Map<string, ValueSource[]>();
  const addSource = (key: string, source: ValueSource): void => {
    const existing = valueSources.get(key);
    if (existing) existing.push(source);
    else valueSources.set(key, [source]);
  };
  if (command.args) {
    const shape = schemaShape(command.args);
    const cliSeen = new Set<string>();
    for (const token of tokenized.tokens) {
      if (
        token.kind !== "known-option" ||
        token.owner !== undefined ||
        cliSeen.has(token.definition.key)
      ) {
        continue;
      }
      cliSeen.add(token.definition.key);
      addSource(token.definition.key, { kind: "cli", flag: token.rawName });
    }
    if (env) {
      const envIssues: HackshIssue[] = [];
      for (const [key, envName] of optionEnvNames(command, envPath)) {
        const value = readEnvValue(env, envName);
        if (value === undefined) continue;
        addSource(key, { kind: "env", name: envName });
        if (input[key] !== undefined) continue;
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
        }
      }
      if (envIssues.length > 0) throw invalidArguments(command, envIssues, commandPath);
    }
    if (config) {
      for (const [key, schema] of Object.entries(shape)) {
        if (key === POSITIONALS_KEY) continue;
        const keyPath = optionConfigKey(key, schema, envPath);
        if (keyPath === undefined) continue;
        for (const layer of config.layers) {
          const found = lookupConfigValue(layer.data, keyPath);
          if (!found.found) continue;
          addSource(key, {
            kind: "config",
            scope: layer.scope,
            file: layer.file,
            keyPath,
          });
          if (input[key] === undefined) input[key] = found.value;
        }
      }
    }
    for (const [key, schema] of Object.entries(shape)) {
      if (key === POSITIONALS_KEY) continue;
      if (readArgInfo(schema).defaultValue !== undefined) addSource(key, { kind: "default" });
    }
  }

  if (!command.args)
    return { args: input as output<S>, passthrough: tokenized.passthrough, extraArgs };
  const result = await safeParseAsync(command.args, input);
  if (!result.success) {
    throw invalidArguments(
      command,
      zodIssues(command, result.error.issues, valueSources, input),
      commandPath,
    );
  }
  return { args: result.data, passthrough: tokenized.passthrough, extraArgs };
}

/**
 * Parse and validate one command segment without routing, builtin handling, or output.
 * Environment variables are read only when `options.env` is provided.
 * Config values are read only from `options.config`. This function does not load files.
 */
export async function parseArgs<S extends ArgsSchema>(
  command: CommandDef<S, Record<string, AnyCommandDef>, any>,
  argv: string[],
  options?: {
    readonly env?: Readonly<Record<string, string | undefined>>;
    readonly config?: LoadedConfig;
  },
): Promise<output<S>> {
  const envPath = command.name ? [command.name] : undefined;
  if (options?.env !== undefined) {
    assertUniqueEnvNames([{ command, path: envPath }], { reserveRuntimeEnv: false });
  }
  if (options?.config !== undefined) assertUniqueConfigKeys(command);
  return (
    await parseCommandArgs(
      command,
      argv,
      tokenizeCommandArgs(command, argv),
      options?.env,
      envPath,
      undefined,
      options?.config,
    )
  ).args;
}
