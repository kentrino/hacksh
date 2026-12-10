import { parseArgs as parseNodeArgs } from "node:util";
import { safeParseAsync, type $ZodIssue, type output } from "zod/v4/core";
import type { AnyCommandDef, CommandDef, RawArgs } from "./command.ts";
import { assertUniqueConfigKeys, lookupConfigValue, type LoadedConfig } from "./config.ts";
import {
  assertUniqueEnvNames,
  commandEnvPath,
  envEncoding,
  jsonObject,
  optionEnvNames,
  readEnvValue,
} from "./environment.ts";
import {
  HackshValidationError,
  type ValidationIssue,
  type ValidationIssueReason,
} from "./errors.ts";
import { aliasList, BOOLEAN_SPELLINGS, kebabCase, parseBooleanValue } from "./options.ts";

const booleanMessage = `expects ${BOOLEAN_SPELLINGS.join(", ")}`;
import type { ResolvedCandidate, ResolvedField, ValueSource } from "./provenance.ts";
import type { UsageBuiltinFlagSummary } from "./usage.ts";
import {
  namedOptionForm,
  omitPositionals,
  optionConfigKey,
  POSITIONALS_KEY,
  readArgInfo,
  readPositionals,
  schemaShape,
  type ArgsSchema,
  type NamedOptionForm,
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
  /** Flag text the user entered. Keeps `--no-` when the tokenizer rewrites the name. */
  readonly enteredFlag: string;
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
  readonly issue: ValidationIssue;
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

/**
 * Built-in flags that the parser recognizes for `command`.
 * Help always appears. Version appears only when `options.version` is true.
 * A short form is omitted when an option of `command` or of a visible ancestor claims that alias.
 */
export function builtinFlags(
  command: AnyCommandDef,
  options: { version: boolean; ancestors?: readonly AnyCommandDef[] },
): readonly UsageBuiltinFlagSummary[] {
  const { aliases } = modelWithAncestors(command, options.ancestors ?? []);
  const flags = (short: string, long: string) =>
    aliases.has(short) ? [`--${long}`] : [`-${short}`, `--${long}`];
  const builtins: UsageBuiltinFlagSummary[] = [
    { name: "help", flags: flags("h", "help"), description: "Show help" },
  ];
  if (options.version) {
    builtins.push({ name: "version", flags: flags("v", "version"), description: "Show version" });
  }
  return builtins;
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

function jsonObjectIssue(kebabName: string): ValidationIssue {
  return {
    arg: optionArg(kebabName),
    message: "expects a JSON object",
    reason: "invalid-json",
    option: kebabName,
  };
}

function enteredFlagText(raw: string | undefined, rawName: string, takesValue: boolean): string {
  if (raw !== undefined && raw.startsWith("--no-") && !takesValue) {
    const equals = raw.indexOf("=");
    return equals === -1 ? raw : raw.slice(0, equals);
  }
  return rawName;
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

/**
 * Split `rawArgs` into tokens for `command`.
 * `acceptVersion` makes `--version` (and `-v` unless claimed) a built-in flag. Only the root segment of a root with `version` passes true.
 */
export function tokenizeCommandArgs(
  command: AnyCommandDef,
  rawArgs: readonly string[],
  ancestors: readonly AnyCommandDef[] = [],
  acceptVersion = false,
): TokenizedCommandArgs {
  const model = modelWithAncestors(command, ancestors);
  const builtinNames = new Map<string, UsageBuiltinFlagSummary["name"]>();
  for (const builtin of builtinFlags(command, { version: acceptVersion, ancestors })) {
    for (const flag of builtin.flags) builtinNames.set(flag, builtin.name);
  }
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
    const builtin = builtinNames.get(token.rawName);
    if (builtin === "help") {
      help = true;
      helpIndex ??= token.index;
    }
    if (builtin === "version") {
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
          const parsedBoolean = parseBooleanValue(token.value ?? "");
          if (parsedBoolean !== undefined) value = parsedBoolean;
          else {
            issues.push({
              index: token.index,
              issue: {
                arg: token.rawName,
                message: booleanMessage,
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
        enteredFlag: enteredFlagText(
          beforeSeparator[token.index],
          token.rawName,
          definition.takesValue,
        ),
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

function positionalPosition(
  command: AnyCommandDef,
  path: readonly PropertyKey[],
): number | undefined {
  if (path[0] !== POSITIONALS_KEY || typeof path[1] !== "number") return undefined;
  const positionals = commandPositionals(command);
  if (!positionals) return undefined;
  if (positionals.rest) return Math.min(path[1], positionals.items.length) + 1;
  if (path[1] < positionals.items.length) return path[1] + 1;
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
): ValidationIssue[] | undefined {
  if (issue.code !== "too_small" || issue.path.length !== 1 || issue.path[0] !== POSITIONALS_KEY) {
    return undefined;
  }
  const positionals = commandPositionals(command);
  if (!positionals || positionals.rest) return undefined;
  const requiredCount = requiredItemCount(positionals);
  if (positionalCount >= requiredCount) return undefined;
  const missing: ValidationIssue[] = [];
  for (let index = positionalCount; index < requiredCount; index++) {
    missing.push({
      arg: displayName(command, [POSITIONALS_KEY, index]),
      message: issue.message,
      reason: "missing-argument",
      positional: index + 1,
      zod: issue,
    });
  }
  return missing;
}

function issueSource(
  source: ValueSource | undefined,
): Partial<Pick<ValidationIssue, "arg" | "env" | "config">> {
  if (source?.kind === "env") return { arg: source.name, env: source.name };
  if (source?.kind === "config") {
    const { scope, file, keyPath } = source;
    return { arg: `${file}:${keyPath.join(".")}`, config: { scope, file, keyPath } };
  }
  return {};
}

function zodIssues(
  command: AnyCommandDef,
  issues: readonly $ZodIssue[],
  valueSources: ReadonlyMap<string, readonly ValueSource[]>,
  input: Readonly<Record<string, unknown>>,
): ValidationIssue[] {
  const positionals = input[POSITIONALS_KEY];
  const positionalCount = Array.isArray(positionals) ? positionals.length : 0;
  const shape = command.args ? schemaShape(command.args) : {};
  return issues.flatMap((issue) => {
    const missing = missingFixedTuple(command, issue, positionalCount);
    if (missing) return missing;
    const [key, element] = issue.path;
    const source = typeof key === "string" ? valueSources.get(key)?.[0] : undefined;
    const option = typeof key === "string" && key !== POSITIONALS_KEY ? kebabCase(key) : undefined;
    const positional = positionalPosition(command, issue.path);
    const schema = typeof key === "string" && option !== undefined ? shape[key] : undefined;
    const index =
      typeof element === "number" && schema && namedOptionForm(schema) === "repeatable"
        ? element + 1
        : undefined;
    return [
      {
        arg: displayName(command, issue.path),
        ...issueSource(source),
        message: issue.message,
        reason: zodReason(issue, input, positionalCount),
        ...(option === undefined ? {} : { option }),
        ...(positional === undefined ? {} : { positional }),
        ...(index === undefined ? {} : { index }),
        zod: issue,
      },
    ];
  });
}

function unexpectedArgumentIssue(arg: string): ValidationIssue {
  const visible = arg.startsWith("--") ? (arg.split("=", 1)[0] ?? arg) : arg;
  return { arg: visible, message: "unexpected argument", reason: "unexpected-argument" };
}

function invalidArguments(
  command: AnyCommandDef,
  issues: readonly ValidationIssue[],
  commandPath: readonly string[] | undefined,
): HackshValidationError {
  const message = `Invalid arguments:\n${issues.map(({ arg, message }) => `  ${arg}: ${message}`).join("\n")}`;
  return new HackshValidationError(message, {
    command,
    issues,
    ...(commandPath === undefined ? {} : { commandPath }),
  });
}

interface CliAttempt {
  readonly token: KnownOptionToken;
  readonly value: unknown;
  readonly hasValue: boolean;
}

export interface ArgLayerResolution {
  readonly input: Record<string, unknown>;
  readonly fields: readonly ResolvedField[];
  readonly extraArgs: string[];
  readonly passthrough: string[];
  readonly tokenizerIssues: readonly ValidationIssue[];
  readonly structuralIssues: readonly ValidationIssue[];
  readonly unexpectedIssues: readonly ValidationIssue[];
  readonly environmentIssues: readonly ValidationIssue[];
}

interface SettledCommandArgs {
  readonly args?: output<ArgsSchema>;
  readonly fields: readonly ResolvedField[];
  readonly issues: readonly ValidationIssue[];
  readonly passthrough: string[];
  readonly extraArgs: string[];
}

function missingValue(tokenized: TokenizedCommandArgs, index: number): boolean {
  return tokenized.issues.some(
    (item) => item.index === index && item.issue.reason === "missing-value",
  );
}

function optionSource(flag: string, count?: number): ValueSource {
  return count === undefined ? { kind: "option", flag } : { kind: "option", flag, count };
}

function candidate(source: ValueSource, value: unknown, hasValue: boolean): ResolvedCandidate {
  return hasValue ? { source, value, hasValue } : { source, hasValue };
}

function optionFlag(key: string, candidates: readonly ResolvedCandidate[]): string {
  const source = candidates[0]?.source;
  return source?.kind === "option" ? source.flag : `--${kebabCase(key)}`;
}

function positionalFields(
  positionals: Positionals,
  positionalValues: readonly string[],
): ResolvedField[] {
  const fields: ResolvedField[] = positionals.items.map((item, index) => {
    const info = readArgInfo(item.schema);
    const candidates: ResolvedCandidate[] = [];
    const provided = positionalValues[index];
    if (provided !== undefined) {
      candidates.push(candidate({ kind: "positional", position: index + 1 }, provided, true));
    } else if (info.defaultValue !== undefined) {
      candidates.push(candidate({ kind: "default" }, info.defaultValue, true));
    }
    return {
      key: item.label,
      name: item.label,
      kind: "argument",
      secret: info.secret,
      candidates,
    };
  });
  if (!positionals.rest) return fields;
  const info = readArgInfo(positionals.rest.schema);
  const restValues = positionalValues.slice(positionals.items.length);
  const candidates: ResolvedCandidate[] = [];
  if (restValues.length > 0) {
    candidates.push(
      candidate(
        { kind: "positional", position: positionals.items.length + 1 },
        [...restValues],
        true,
      ),
    );
  } else if (info.defaultValue !== undefined) {
    candidates.push(candidate({ kind: "default" }, info.defaultValue, true));
  }
  fields.push({
    key: positionals.rest.label,
    name: positionals.rest.label,
    kind: "argument",
    secret: info.secret,
    candidates,
  });
  return fields;
}

/**
 * Resolve one command segment's candidates.
 * The first candidate is the one parsing adopts. Later candidates are shadowed, in priority order.
 * `parseCommandArgs` and `explainCommand` both call this, so the layer order lives in one place.
 */
export function resolveArgLayers(
  command: AnyCommandDef,
  tokenized: TokenizedCommandArgs,
  env: Readonly<Record<string, string | undefined>> | undefined,
  envPath: readonly string[] | undefined,
  config: LoadedConfig | undefined,
  allowUnknownArgs = command.allowUnknownArgs ?? false,
  includePositionals = true,
): ArgLayerResolution {
  const input: Record<string, unknown> = {};
  const positionals = includePositionals ? commandPositionals(command) : undefined;
  const positionalValues: string[] = [];
  if (positionals) input[POSITIONALS_KEY] = positionalValues;
  const extraArgs: string[] = [];
  const repeated = new Map<string, string[]>();
  const seen = new Set<string>();
  const duplicated = new Set<string>();
  const attempts = new Map<string, CliAttempt[]>();
  const structuralIssues: ValidationIssue[] = [];
  const record = (key: string, token: KnownOptionToken, value: unknown, hasValue: boolean) => {
    const list = attempts.get(key) ?? [];
    list.push({ token, value, hasValue });
    attempts.set(key, list);
  };

  for (const token of tokenized.tokens) {
    if (token.kind === "known-option") {
      const { key, kebabName, form } = token.definition;
      const raw = typeof token.value === "string" ? token.value : "";
      if (form === "repeatable") {
        const values = repeated.get(key) ?? [];
        repeated.set(key, values);
        input[key] = values;
        if (!missingValue(tokenized, token.index)) values.push(raw);
        record(key, token, raw, true);
      } else if (seen.has(key)) {
        if (!duplicated.has(key)) {
          duplicated.add(key);
          structuralIssues.push({
            arg: optionArg(kebabName),
            message: "cannot be specified more than once",
            reason: "duplicate-option",
            option: kebabName,
          });
        }
        if (form === "json") {
          const parsed = jsonObject(raw);
          record(key, token, parsed ?? raw, parsed !== undefined || raw !== "");
        } else {
          record(key, token, token.value, !missingValue(tokenized, token.index));
        }
      } else if (form === "single") {
        seen.add(key);
        const missing = missingValue(tokenized, token.index);
        if (!missing) input[key] = token.value;
        record(key, token, token.value, !missing);
      } else {
        seen.add(key);
        const parsed = jsonObject(raw);
        if (parsed === undefined) structuralIssues.push(jsonObjectIssue(kebabName));
        else input[key] = parsed;
        record(
          key,
          token,
          parsed ?? raw,
          parsed !== undefined || !missingValue(tokenized, token.index),
        );
      }
    } else if (token.kind === "unknown-option") extraArgs.push(token.value);
    else if (
      positionals &&
      (positionals.rest || positionalValues.length < positionals.items.length)
    ) {
      positionalValues.push(token.value);
    } else extraArgs.push(token.value);
  }

  const unexpectedIssues =
    !allowUnknownArgs && extraArgs.length > 0 ? extraArgs.map(unexpectedArgumentIssue) : [];
  const environmentIssues: ValidationIssue[] = [];
  const shape = command.args ? schemaShape(command.args) : {};
  const candidatesByKey = new Map<string, ResolvedCandidate[]>();

  for (const [key, schema] of Object.entries(shape)) {
    if (key === POSITIONALS_KEY) continue;
    const form = namedOptionForm(schema);
    const recorded = attempts.get(key) ?? [];
    const candidates: ResolvedCandidate[] = [];
    if (recorded.length > 0 && form === "repeatable") {
      const count = recorded.length > 1 ? recorded.length : undefined;
      candidates.push(
        candidate(
          optionSource(recorded[0]!.token.enteredFlag, count),
          input[key],
          input[key] !== undefined,
        ),
      );
    } else {
      for (const attempt of recorded) {
        candidates.push(
          candidate(optionSource(attempt.token.enteredFlag), attempt.value, attempt.hasValue),
        );
      }
    }
    candidatesByKey.set(key, candidates);
  }

  if (env && command.args) {
    for (const [key, envName] of optionEnvNames(command, envPath)) {
      const value = readEnvValue(env, envName);
      if (value === undefined) continue;
      const candidates = candidatesByKey.get(key) ?? [];
      candidatesByKey.set(key, candidates);
      const encoding = envEncoding(namedOptionForm(shape[key]!) ?? "single");
      if (encoding) {
        const decoded = encoding.decode(value);
        candidates.push(candidate({ kind: "env", name: envName }, decoded ?? value, true));
        if (input[key] !== undefined) continue;
        if (decoded === undefined) {
          environmentIssues.push({
            arg: envName,
            message: encoding.message,
            reason: "invalid-json",
            option: kebabCase(key),
            env: envName,
          });
          continue;
        }
        input[key] = decoded;
        continue;
      }
      const takesValue = readArgInfo(shape[key]!).takesValue;
      const parsedBoolean = takesValue ? undefined : parseBooleanValue(value);
      const valid = takesValue || parsedBoolean !== undefined;
      const parsed = takesValue ? value : parsedBoolean;
      candidates.push(candidate({ kind: "env", name: envName }, valid ? parsed : value, true));
      if (input[key] !== undefined) continue;
      if (!valid) {
        environmentIssues.push({
          arg: envName,
          message: booleanMessage,
          reason: "invalid-boolean",
          option: kebabCase(key),
          env: envName,
        });
        continue;
      }
      input[key] = parsed;
    }
  }

  if (config && command.args) {
    for (const [key, schema] of Object.entries(shape)) {
      if (key === POSITIONALS_KEY) continue;
      const keyPath = optionConfigKey(key, schema, envPath);
      if (keyPath === undefined) continue;
      for (const layer of config.layers) {
        const found = lookupConfigValue(layer.data, keyPath);
        if (!found.found) continue;
        const candidates = candidatesByKey.get(key) ?? [];
        candidates.push(
          candidate(
            { kind: "config", scope: layer.scope, file: layer.file, keyPath: [...keyPath] },
            found.value,
            true,
          ),
        );
        candidatesByKey.set(key, candidates);
        if (input[key] === undefined) input[key] = found.value;
      }
    }
  }

  const fields: ResolvedField[] = [];
  for (const [key, schema] of Object.entries(shape)) {
    if (key === POSITIONALS_KEY) {
      if (positionals) fields.push(...positionalFields(positionals, positionalValues));
      continue;
    }
    const info = readArgInfo(schema);
    const candidates = candidatesByKey.get(key) ?? [];
    if (info.defaultValue !== undefined) {
      candidates.push(candidate({ kind: "default" }, info.defaultValue, true));
    }
    fields.push({
      key,
      name: kebabCase(key),
      kind: "option",
      flag: optionFlag(key, candidates),
      secret: info.secret,
      candidates,
    });
  }

  return {
    input,
    fields,
    extraArgs,
    passthrough: tokenized.passthrough,
    tokenizerIssues: tokenized.issues.map(({ issue }) => issue),
    structuralIssues,
    unexpectedIssues,
    environmentIssues,
  };
}

function layerIssues(resolved: ArgLayerResolution): readonly ValidationIssue[] {
  if (resolved.tokenizerIssues.length > 0) return resolved.tokenizerIssues;
  if (resolved.structuralIssues.length > 0) return resolved.structuralIssues;
  if (resolved.unexpectedIssues.length > 0) return resolved.unexpectedIssues;
  return resolved.environmentIssues;
}

function sourceMap(fields: readonly ResolvedField[]): ReadonlyMap<string, readonly ValueSource[]> {
  const sources = new Map<string, ValueSource[]>();
  for (const field of fields) {
    if (field.kind !== "option" || field.candidates.length === 0) continue;
    sources.set(
      field.key,
      field.candidates.map((item) => item.source),
    );
  }
  return sources;
}

export async function settleCommandArgs(
  command: AnyCommandDef,
  tokenized: TokenizedCommandArgs,
  env: Readonly<Record<string, string | undefined>> | undefined,
  envPath: readonly string[] | undefined,
  config: LoadedConfig | undefined,
  allowUnknownArgs?: boolean,
  includePositionals = true,
): Promise<SettledCommandArgs> {
  const resolved = resolveArgLayers(
    command,
    tokenized,
    env,
    envPath,
    config,
    allowUnknownArgs,
    includePositionals,
  );
  const issues = [...layerIssues(resolved)];
  if (issues.length > 0 || !command.args) {
    return {
      ...(issues.length > 0 ? {} : { args: resolved.input as output<ArgsSchema> }),
      fields: resolved.fields,
      issues,
      passthrough: resolved.passthrough,
      extraArgs: resolved.extraArgs,
    };
  }
  const schema = includePositionals ? command.args : omitPositionals(command.args);
  const result = await safeParseAsync(schema, resolved.input);
  if (!result.success) {
    return {
      fields: resolved.fields,
      issues: zodIssues(command, result.error.issues, sourceMap(resolved.fields), resolved.input),
      passthrough: resolved.passthrough,
      extraArgs: resolved.extraArgs,
    };
  }
  return {
    args: result.data as output<ArgsSchema>,
    fields: resolved.fields,
    issues: [],
    passthrough: resolved.passthrough,
    extraArgs: resolved.extraArgs,
  };
}

export async function parseCommandArgs<S extends ArgsSchema>(
  command: CommandDef<S, Record<string, AnyCommandDef>, any>,
  rawArgs: readonly string[],
  tokenized: TokenizedCommandArgs = tokenizeCommandArgs(command, rawArgs),
  env?: Readonly<Record<string, string | undefined>>,
  envPath?: readonly string[],
  commandPath?: readonly string[],
  config?: LoadedConfig,
  allowUnknownArgs?: boolean,
  includePositionals = true,
): Promise<ParsedCommand<S>> {
  const settled = await settleCommandArgs(
    command,
    tokenized,
    env,
    envPath,
    config,
    allowUnknownArgs,
    includePositionals,
  );
  if (settled.issues.length > 0) throw invalidArguments(command, settled.issues, commandPath);
  return {
    args: settled.args as output<S>,
    passthrough: settled.passthrough,
    extraArgs: settled.extraArgs,
  };
}

/**
 * Parse and validate one command segment without routing, builtin handling, or output.
 * Environment variables are read only when `options.env` is provided.
 * Config values are read only from `options.config`. This function does not load files.
 */
export interface ParseArgsOptions {
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly config?: LoadedConfig;
}

/** Result of `parseArgs`: validated values and the raw argument tokens. */
export interface ParseArgsResult<S extends ArgsSchema> {
  args: output<S>;
  rawArgs: RawArgs;
}

export async function parseArgs<S extends ArgsSchema>(
  command: CommandDef<S, Record<string, AnyCommandDef>, any>,
  argv: readonly string[],
  options?: ParseArgsOptions,
): Promise<ParseArgsResult<S>> {
  const envPath = commandEnvPath(command.name, []);
  if (options?.env !== undefined) {
    assertUniqueEnvNames([{ command, path: envPath }], { reserveRuntimeEnv: false });
  }
  if (options?.config !== undefined) assertUniqueConfigKeys(command);
  const parsed = await parseCommandArgs(
    command,
    argv,
    tokenizeCommandArgs(command, argv),
    options?.env,
    envPath,
    undefined,
    options?.config,
  );
  return {
    args: parsed.args,
    rawArgs: { argv: [...argv], unknown: parsed.extraArgs, passthrough: parsed.passthrough },
  };
}
