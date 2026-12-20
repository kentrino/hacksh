import type { $ZodType, output } from "zod/v4/core";
import {
  aliasList,
  isArrayInput,
  kebabCase,
  namedOptionForm,
  POSITIONALS_KEY,
  readArgInfo,
  readPositionals,
  schemaCarriesConstraint,
  schemaShape,
  unsupportedNamedOptionPhrase,
  type ArgInfo,
  type ArgsSchema,
  type EmptyArgs,
  type NamedOptionForm,
} from "@hacksh/schema";

/** Unparsed CLI argument tokens. Not standard input (`ctx.stdin`) or prompt input. */
export interface RawArgs {
  /** Argv tokens owned by this command. */
  argv: string[];
  /** Unknown options and excess positionals kept when `allowUnknownArgs` is true. */
  unknown: string[];
  /** Arguments after `--`. */
  passthrough: string[];
}

/**
 * Named options of a root schema.
 * An empty schema is `{}`. `positionals` stays on `args`.
 */
export type ResolvedRootNamedArgs<S extends ArgsSchema> = [S] extends [EmptyArgs]
  ? [EmptyArgs] extends [S]
    ? {}
    : Omit<output<S>, typeof POSITIONALS_KEY>
  : Omit<output<S>, typeof POSITIONALS_KEY>;

export const BUILTIN_COMPLETION_COMMAND = Symbol.for("hacksh.builtin.completion");

/** Pure command declaration needed for parsing, routing, validation, and provenance. */
export interface CommandSpec<
  S extends ArgsSchema = ArgsSchema,
  Children extends Record<string, AnyCommandSpec> = Record<string, AnyCommandSpec>,
> {
  name?: string;
  /** Alternative names for this command when registered under a parent's `subCommands`. Ignored on the root command. */
  alias?: string | readonly string[];
  version?: string;
  description?: string;
  hidden?: boolean;
  /** Keep unknown options and excess positionals in rawArgs.unknown. Inherits from the parent; defaults to false. */
  allowUnknownArgs?: boolean;
  /** Interactively pick subcommands and prompt for arguments when none are given on a TTY. Inherits from the parent; defaults to true. */
  autoPrompt?: boolean;
  /** On the root command, opt in to built-in zsh shell completion (`completion install`, `completion zsh`, and hidden `__complete`). */
  completion?: boolean;
  args?: S;
  /** Root schema this command reads. */
  rootArgs?: ArgsSchema;
  subCommands?: Children;
  [BUILTIN_COMPLETION_COMMAND]?: true;
}

export type AnyCommandSpec = CommandSpec<ArgsSchema, Record<string, any>>;

const COMMAND_NAME_PATTERN = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;

export function assertValidCommandName(name: unknown, label = "Command name"): string {
  if (typeof name !== "string" || !COMMAND_NAME_PATTERN.test(name)) {
    const display = typeof name === "string" ? `\`${name}\`` : String(name);
    throw new TypeError(
      `${label} ${display} must be kebab-case (lowercase letters, digits, and single internal hyphens, starting with a letter)`,
    );
  }
  return name;
}

export interface MatchedSubcommand<T extends AnyCommandSpec> {
  readonly key: string;
  readonly command: T;
}

/** Return a command's declared aliases as a normalized array without mutating the command. */
export function commandAliases(command: AnyCommandSpec): readonly string[] {
  if (command.alias === undefined) return [];
  return typeof command.alias === "string" ? [command.alias] : [...command.alias];
}

function validateCommandAliases(alias: unknown): readonly string[] {
  if (alias === undefined) return [];
  if (typeof alias !== "string" && !Array.isArray(alias)) {
    throw new TypeError("Subcommand alias must be a string or an array of strings");
  }
  const list = typeof alias === "string" ? [alias] : alias;
  const seen = new Set<string>();
  for (const entry of list) {
    assertValidCommandName(entry, "Subcommand alias");
    if (seen.has(entry)) {
      throw new TypeError(`Duplicate subcommand alias \`${entry}\``);
    }
    seen.add(entry);
  }
  return [...seen];
}

function validateSubCommands(subCommands: Record<string, AnyCommandSpec>): void {
  const entries = Object.entries(subCommands);
  const owners = new Map<string, { kind: "canonical" | "alias"; owner: string }>();
  for (const [key] of entries) {
    assertValidCommandName(key, "Subcommand name");
    owners.set(key, { kind: "canonical", owner: key });
  }
  for (const [key, child] of entries) {
    if (child === undefined) continue;
    for (const alias of validateCommandAliases(child.alias)) {
      const existing = owners.get(alias);
      if (existing !== undefined) {
        if (existing.kind === "canonical" && existing.owner === key) {
          throw new TypeError(
            `Subcommand alias \`${alias}\` on \`${key}\` duplicates its canonical name`,
          );
        }
        if (existing.kind === "canonical") {
          throw new TypeError(
            `Subcommand alias \`${alias}\` on \`${key}\` collides with subcommand \`${existing.owner}\``,
          );
        }
        throw new TypeError(
          `Subcommand alias \`${alias}\` on \`${key}\` collides with alias on \`${existing.owner}\``,
        );
      }
      owners.set(alias, { kind: "alias", owner: key });
    }
  }
}

export function findSubcommandEntry<T extends AnyCommandSpec>(
  command: T,
  token: string,
): MatchedSubcommand<T> | undefined {
  const children = command.subCommands;
  if (token === "" || !children) return undefined;
  if (Object.hasOwn(children, token)) {
    const child = children[token] as T | undefined;
    if (child !== undefined) return { key: token, command: child };
  }
  for (const [key, child] of Object.entries(children)) {
    if (child !== undefined && commandAliases(child).includes(token)) {
      return { key, command: child as T };
    }
  }
  return undefined;
}

export function findSubcommand<T extends AnyCommandSpec>(command: T, key: string): T | undefined {
  return findSubcommandEntry(command, key)?.command;
}

export function resolveCommandPath<T extends AnyCommandSpec>(
  root: T,
  commandPath: readonly string[],
): { command: T; commandPath: readonly string[]; unknownToken?: string } {
  let command = root;
  const canonicalPath: string[] = [];
  for (const token of commandPath) {
    const match = findSubcommandEntry(command, token);
    if (match === undefined) return { command, commandPath: canonicalPath, unknownToken: token };
    canonicalPath.push(match.key);
    command = match.command;
  }
  return { command, commandPath: canonicalPath };
}

function validateArgsSchema(
  schema: ArgsSchema,
  label = "Arguments",
): ReturnType<typeof readPositionals> {
  const shape = schemaShape(schema);
  if (typeof shape !== "object" || shape === null) {
    throw new TypeError(`${label} must be a Zod object schema`);
  }
  const positionals = readPositionals(shape);

  if (positionals) {
    let sawOptional = false;
    for (const { schema: item, label } of positionals.items) {
      const info = readArgInfo(item);
      if (
        info.alias !== undefined ||
        info.env !== undefined ||
        info.config !== undefined ||
        info.valueName !== undefined
      ) {
        throw new TypeError(
          `Positional argument \`${label}\` cannot have alias, env, config, or valueName metadata`,
        );
      }
      if (isArrayInput(item)) {
        throw new TypeError(
          `Positional argument \`${label}\` cannot be an array; use a tuple rest`,
        );
      }
      if (!info.takesValue) {
        throw new TypeError(`Boolean argument \`${label}\` cannot be positional`);
      }
      if (sawOptional && info.required) {
        throw new TypeError(
          `Required positional \`${label}\` cannot follow an optional positional`,
        );
      }
      sawOptional ||= !info.required;
    }
    if (positionals.rest) {
      const info = readArgInfo(positionals.rest.schema);
      if (
        info.alias !== undefined ||
        info.env !== undefined ||
        info.config !== undefined ||
        info.valueName !== undefined
      ) {
        throw new TypeError(
          `Positional argument \`${positionals.rest.label}\` cannot have alias, env, config, or valueName metadata`,
        );
      }
    }
  }

  const usedAliases = new Set<string>();
  for (const [key, field] of Object.entries(shape)) {
    const options = readArgInfo(field);
    if (key === POSITIONALS_KEY) {
      if (
        options.alias !== undefined ||
        options.env !== undefined ||
        options.config !== undefined ||
        options.valueName !== undefined
      ) {
        throw new TypeError(
          "Positional arguments cannot have alias, env, config, or valueName metadata",
        );
      }
      continue;
    }
    if (namedOptionForm(field) === undefined) {
      throw new TypeError(`Option \`${key}\` cannot use ${unsupportedNamedOptionPhrase(field)}`);
    }
    if (options.env === "") {
      throw new TypeError(`Environment variable name for \`${key}\` cannot be empty`);
    }
    if (options.alias === undefined) continue;
    for (const alias of aliasList(options.alias)) {
      if (alias.length !== 1)
        throw new TypeError(`Alias \`${alias}\` must be exactly one character`);
      if (usedAliases.has(alias)) throw new TypeError(`Duplicate alias \`${alias}\``);
      usedAliases.add(alias);
    }
  }

  for (const key of Object.keys(shape)) {
    if (key === "help" || key === "version") {
      throw new TypeError(`Option \`${key}\` conflicts with the builtin --${key}`);
    }
    if (key !== POSITIONALS_KEY && /^no[-A-Z]/.test(key)) {
      throw new TypeError(`Option \`${key}\` conflicts with --no- negation`);
    }
  }

  return positionals;
}

function assertHybridArgsConstraint(command: AnyCommandSpec, hasPositionals: boolean): void {
  if (
    command.args &&
    hasPositionals &&
    command.subCommands &&
    Object.keys(command.subCommands).length > 0 &&
    schemaCarriesConstraint(command.args)
  ) {
    throw new TypeError(
      "A command with both positional arguments and subcommands cannot use object-level schema checks or transforms",
    );
  }
}

function validateCompletionCollision(subCommands: Record<string, AnyCommandSpec>): void {
  for (const [key, child] of Object.entries(subCommands)) {
    if (child === undefined) continue;
    if (key === "completion" && child[BUILTIN_COMPLETION_COMMAND] !== true) {
      throw new TypeError("Subcommand `completion` collides with built-in shell completion");
    }
    if (key === "__complete") {
      throw new TypeError("Subcommand `__complete` collides with built-in shell completion");
    }
    for (const alias of commandAliases(child)) {
      if (alias === "completion" || alias === "__complete") {
        throw new TypeError(
          `Subcommand alias \`${alias}\` on \`${key}\` collides with built-in shell completion`,
        );
      }
    }
  }
}

export function validateCommand<T extends AnyCommandSpec>(def: T): T {
  if (def.name !== undefined) {
    assertValidCommandName(def.name, "Command name");
  }
  if (def.alias !== undefined) {
    validateCommandAliases(def.alias);
  }
  if (def.completion !== undefined && typeof def.completion !== "boolean") {
    throw new TypeError("completion must be a boolean");
  }
  if (def.subCommands !== undefined) {
    validateSubCommands(def.subCommands);
    if (def.completion === true) {
      validateCompletionCollision(def.subCommands);
    }
  }
  if (def.allowUnknownArgs !== undefined && typeof def.allowUnknownArgs !== "boolean") {
    throw new TypeError("allowUnknownArgs must be a boolean");
  }
  if (def.autoPrompt !== undefined && typeof def.autoPrompt !== "boolean") {
    throw new TypeError("autoPrompt must be a boolean");
  }
  if (def.args) {
    const positionals = validateArgsSchema(def.args);
    assertHybridArgsConstraint(def, Boolean(positionals));
  }
  if (def.rootArgs !== undefined) {
    validateArgsSchema(def.rootArgs, "rootArgs");
  }
  return def;
}

function commandLabel(path: readonly string[], command: AnyCommandSpec): string {
  if (path.length > 0) return path.join(" ");
  return command.name ?? "command";
}

export interface OptionDescriptor {
  readonly key: string;
  readonly kebabName: string;
  readonly aliases: readonly string[];
  readonly acceptedNames: readonly string[];
  readonly takesValue: boolean;
  readonly form: NamedOptionForm;
  readonly schema: $ZodType;
  readonly info: ArgInfo;
}

/** Describe a command's named options in declaration order, excluding positionals. */
export function describeOptions(command: AnyCommandSpec): readonly OptionDescriptor[] {
  if (!command.args) return [];
  const options: OptionDescriptor[] = [];
  for (const [key, schema] of Object.entries(schemaShape(command.args))) {
    if (key === POSITIONALS_KEY) continue;
    const info = readArgInfo(schema);
    const kebabName = kebabCase(key);
    const aliases = info.alias === undefined ? [] : [...aliasList(info.alias)];
    const acceptedNames = [...new Set([kebabName, key, ...aliases])];
    options.push({
      key,
      kebabName,
      aliases,
      acceptedNames,
      takesValue: info.takesValue,
      form: namedOptionForm(schema) ?? "single",
      schema,
      info,
    });
  }
  return options;
}

function optionFlags(command: AnyCommandSpec): readonly string[] {
  const flags: string[] = [];
  for (const option of describeOptions(command)) {
    const aliasSet = new Set(option.aliases);
    for (const name of option.acceptedNames) {
      if (name === option.kebabName || name === option.key) {
        flags.push(`--${name}`);
        if (!option.takesValue) flags.push(`--no-${name}`);
      }
      if (aliasSet.has(name)) {
        flags.push(`-${name}`);
      }
    }
  }
  return flags;
}

function namedOptionKeys(schema: ArgsSchema | undefined): readonly string[] {
  if (schema === undefined) return [];
  return Object.keys(schemaShape(schema)).filter((key) => key !== POSITIONALS_KEY);
}

/**
 * Check a root command tree before it runs.
 * `runCommand`, `runMain`, `runTestCommand`, `explainCommand`, and `describeCommandTree` call this.
 * `summarizeUsage`, `renderUsage`, and `showUsage` do not, so they accept partial trees.
 */
export function assertRootCommandTree<T extends AnyCommandSpec>(root: T): void {
  if (root.name === undefined) {
    throw new TypeError("The root command must define a name");
  }
  if (root.rootArgs !== undefined) {
    throw new TypeError("The root command cannot define rootArgs; define its options in args");
  }
  const rootLabel = commandLabel([], root);
  const rootFlags = new Set(optionFlags(root));
  const rootKeys = new Set(namedOptionKeys(root.args));
  const visit = (command: AnyCommandSpec, path: readonly string[]): void => {
    if (command.args) {
      assertHybridArgsConstraint(command, Boolean(readPositionals(schemaShape(command.args))));
    }
    if (path.length > 0) {
      if (command.completion !== undefined) {
        throw new TypeError("Only the root command can enable completion");
      }
      const label = commandLabel(path, command);
      for (const flag of optionFlags(command)) {
        if (!rootFlags.has(flag)) continue;
        throw new TypeError(
          `Option \`${flag}\` on \`${label}\` collides with \`${flag}\` on \`${rootLabel}\``,
        );
      }
      if (command.rootArgs !== undefined) {
        const missing = namedOptionKeys(command.rootArgs).filter((key) => !rootKeys.has(key));
        if (missing.length > 0) {
          const quoted = missing.map((key) => `\`${key}\``).join(", ");
          const noun = missing.length === 1 ? "key" : "keys";
          const verb = missing.length === 1 ? "is" : "are";
          throw new TypeError(
            `Command \`${label}\` rootArgs ${noun} ${quoted} ${verb} not defined on the root command`,
          );
        }
      }
    }
    if (command.subCommands !== undefined) {
      validateSubCommands(command.subCommands);
      if (path.length === 0 && command.completion === true) {
        validateCompletionCollision(command.subCommands);
      }
    }
    for (const [key, child] of Object.entries(command.subCommands ?? {})) {
      visit(child, [...path, key]);
    }
  };
  visit(root, []);
}
