import type { output } from "zod/v4/core";
import type { Output } from "./command-output.ts";
import type { Exec } from "./exec.ts";
import type { Logger } from "./logger.ts";
import type { AppPaths } from "./paths.ts";
import type { Printer, PrintStream } from "./printer.ts";
import type { Prompter } from "./prompts.ts";
import type { WaitOptions } from "./wait.ts";
import type { Stdin } from "./stdin.ts";
import { aliasList, kebabCase } from "./options.ts";
import {
  isArrayInput,
  namedOptionForm,
  unsupportedNamedOptionPhrase,
  POSITIONALS_KEY,
  readArgInfo,
  readPositionals,
  schemaCarriesConstraint,
  schemaShape,
  type ArgsSchema,
  type EmptyArgs,
} from "./schema.ts";

/** Unparsed CLI argument tokens. Not standard input (`ctx.stdin`) or prompt input. */
export interface RawArgs {
  /** Argv tokens owned by this command. */
  argv: string[];
  /** Unknown options and excess positionals kept when `allowUnknownArgs` is true. */
  unknown: string[];
  /** Arguments after `--`. */
  passthrough: string[];
}

/** Context fields shared by every command kind. */
export interface BaseCommandContext<S extends ArgsSchema, Data = unknown, Root = unknown> {
  command: CommandDef<S>;
  /** Subcommand keys from the invocation root to this command. Empty at the root. */
  readonly commandPath: readonly string[];
  /**
   * Help for this command as invoked, including the root synopsis, environment names, and root options.
   */
  renderUsage(): string;
  args: output<S>;
  /** Named options parsed for the root command. Positional arguments are omitted. */
  rootArgs: Root;
  rawArgs: RawArgs;
  logger: Logger;
  /**
   * Show `options.message` on stderr while `work` runs and resolve with its result.
   * Non-interactive invocations run `work` without animation.
   */
  wait: <T>(work: () => T | Promise<T>, options: WaitOptions) => Promise<T>;
  exec: Exec;
  signal: AbortSignal;
  data: Data;
  /** OS config, cache, data, and state directories for the root command name. */
  readonly paths: AppPaths;
}

export interface CommandContext<
  S extends ArgsSchema,
  Data = unknown,
  Root = unknown,
> extends BaseCommandContext<S, Data, Root> {
  /**
   * Print the help from `renderUsage`. Omit `printer` to use the invocation printer. `stream` defaults to stdout.
   */
  showUsage(options?: { printer?: Printer; stream?: PrintStream }): Promise<void>;
  output: Output;
  prompt: Prompter;
  stdin: Stdin;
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

type SchemaRoot<Schema> = [Schema] extends [ArgsSchema] ? ResolvedRootNamedArgs<Schema> : unknown;

export interface CommandDef<
  S extends ArgsSchema = EmptyArgs,
  Children extends Record<string, AnyCommandDef> = Record<string, AnyCommandDef>,
  in Data = unknown,
  in Root = unknown,
> {
  name?: string;
  /**
   * On the root command, enables `--version` (and `-v` unless a user option claims the alias `v`).
   * Without it, `--version` is an unknown option.
   * A string other than `"auto"` is printed as is.
   * `"auto"` reads `version` from the nearest `package.json` above the real path of `process.argv[1]`.
   * Only that one file is read, and an `Error` is thrown when it is missing, unreadable, not JSON, or has no string `version`.
   * On a subcommand, this only appears in the help heading and does not enable `--version`.
   */
  version?: string;
  description?: string;
  hidden?: boolean;
  /** Keep unknown options and excess positionals in rawArgs.unknown. Inherits from the parent; defaults to false. */
  allowUnknownArgs?: boolean;
  args?: S;
  /** Root schema this command reads. Omit it to type `ctx.rootArgs` as `unknown`. */
  rootArgs?: ArgsSchema;
  subCommands?: Children;
  /**
   * Return nothing for exit code 0, or an integer exit code from 0 to 255. Any other value is a
   * programmer error: `runCommand` rejects with `TypeError` without calling `onError`.
   */
  run?(context: CommandContext<S, Data, Root>): number | void | Promise<number | void>;
}

/**
 * A command definition that sets `name`.
 * `defineCommand` returns it when the definition has a string `name`.
 * `runMain`, `runCommand`, `runTestCommand`, and `explainCommand` accept only this as the root.
 */
export interface NamedCommandDef<
  S extends ArgsSchema = EmptyArgs,
  Children extends Record<string, AnyCommandDef> = Record<string, AnyCommandDef>,
  in Data = unknown,
  in Root = unknown,
> extends CommandDef<S, Children, Data, Root> {
  name: string;
}

/**
 * Root type accepted by `runCommand`, `runMain`, `runTestCommand`, and `explainCommand`.
 * A named command without `rootArgs` is assignable. One that sets `rootArgs` is not.
 * Annotate roots with this type rather than `NamedCommandDef`, whose `rootArgs` may be set.
 */
export type RootCommandDef<
  S extends ArgsSchema = EmptyArgs,
  Children extends Record<string, AnyCommandDef> = Record<string, AnyCommandDef>,
  Data = unknown,
  Root = unknown,
> = NamedCommandDef<S, Children, Data, Root> & {
  rootArgs?: undefined;
  // Intersections are compared structurally, where the method `run` is bivariant.
  // This property form checks `Root` strictly, as the `in Root` annotation intends.
  run?: (context: CommandContext<any, any, Root>) => unknown;
};

export type AnyCommandDef = CommandDef<ArgsSchema, Record<string, any>, any, any>;

export type ChildCommand<Data> = CommandDef<ArgsSchema, Record<string, AnyCommandDef>, Data, any>;

type CommandRootOf<T> = [T] extends [never]
  ? unknown
  : [T] extends [CommandDef<any, any, any, infer R>]
    ? R
    : unknown;

type DropUnknown<T> = T extends unknown ? ([unknown] extends [T] ? never : T) : never;

type UnionToIntersection<U> = (U extends unknown ? (arg: U) => void : never) extends (
  arg: infer I,
) => void
  ? I
  : never;

type IntersectKnown<U> = [DropUnknown<U>] extends [never]
  ? unknown
  : UnionToIntersection<DropUnknown<U>>;

type ChildRoots<Children> = IntersectKnown<CommandRootOf<Children[keyof Children]>>;

type CombineRoots<Own, ChildrenRoot> = [unknown] extends [Own]
  ? [unknown] extends [ChildrenRoot]
    ? unknown
    : ChildrenRoot
  : [unknown] extends [ChildrenRoot]
    ? Own
    : Own & ChildrenRoot;

export type BubbledRoot<RootSchema, Children> = CombineRoots<
  SchemaRoot<RootSchema>,
  ChildRoots<Children>
>;

export type CommandBody<
  S extends ArgsSchema,
  Children extends Record<string, AnyCommandDef>,
  Data,
  Root,
  Name extends string | undefined,
> = Omit<CommandDef<S, Children, Data, Root>, "rootArgs" | "name"> & { name?: Name };

type WithRootArgs<
  S extends ArgsSchema,
  Children extends Record<string, ChildCommand<Data>>,
  Data,
  RootSchema extends ArgsSchema,
  Name extends string | undefined,
> = CommandBody<S, Children, Data, ResolvedRootNamedArgs<RootSchema>, Name> & {
  rootArgs: RootSchema;
};

type WithoutRootArgs<
  S extends ArgsSchema,
  Children extends Record<string, ChildCommand<Data>>,
  Data,
  Name extends string | undefined,
> = CommandBody<S, Children, Data, unknown, Name> & { rootArgs?: undefined };

/** `NamedCommandDef` when the definition sets a string `name`, otherwise `CommandDef`. */
export type DefinedCommand<
  S extends ArgsSchema,
  Children extends Record<string, AnyCommandDef>,
  Data,
  Root,
  Name,
> = [Name] extends [string]
  ? NamedCommandDef<S, Children, Data, Root>
  : CommandDef<S, Children, Data, Root>;

export interface DefineCommand<Data> {
  <
    RootSchema extends ArgsSchema,
    S extends ArgsSchema = EmptyArgs,
    Children extends Record<string, ChildCommand<Data>> = {},
    Name extends string | undefined = undefined,
  >(
    def: WithRootArgs<S, Children, Data, RootSchema, Name>,
  ): NoInfer<
    DefinedCommand<S, Children, Data, BubbledRoot<RootSchema, Children>, Name> & {
      rootArgs: RootSchema;
    }
  >;
  <
    S extends ArgsSchema = EmptyArgs,
    Children extends Record<string, ChildCommand<Data>> = {},
    Name extends string | undefined = undefined,
  >(
    def: WithoutRootArgs<S, Children, Data, Name>,
  ): NoInfer<
    DefinedCommand<S, Children, Data, BubbledRoot<undefined, Children>, Name> & {
      rootArgs?: undefined;
    }
  >;
}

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

export function findSubcommand(command: AnyCommandDef, key: string): AnyCommandDef | undefined {
  const children = command.subCommands;
  return key !== "" && children && Object.hasOwn(children, key) ? children[key] : undefined;
}

export function resolveCommandPath(
  root: AnyCommandDef,
  commandPath: readonly string[],
): { command: AnyCommandDef; unknownToken?: string } {
  let command = root;
  for (const key of commandPath) {
    const child = findSubcommand(command, key);
    if (child === undefined) return { command, unknownToken: key };
    command = child;
  }
  return { command };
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

function assertHybridArgsConstraint(command: AnyCommandDef, hasPositionals: boolean): void {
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

export function validateCommand(def: AnyCommandDef): AnyCommandDef {
  if (def.name !== undefined) {
    assertValidCommandName(def.name, "Command name");
  }
  if (def.subCommands !== undefined) {
    for (const key of Object.keys(def.subCommands)) {
      assertValidCommandName(key, "Subcommand name");
    }
  }
  if (def.allowUnknownArgs !== undefined && typeof def.allowUnknownArgs !== "boolean") {
    throw new TypeError("allowUnknownArgs must be a boolean");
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

function commandLabel(path: readonly string[], command: AnyCommandDef): string {
  if (path.length > 0) return path.join(" ");
  return command.name ?? "command";
}

function optionFlags(command: AnyCommandDef): readonly string[] {
  if (!command.args) return [];
  const flags: string[] = [];
  for (const [key, schema] of Object.entries(schemaShape(command.args))) {
    if (key === POSITIONALS_KEY) continue;
    const name = kebabCase(key);
    const info = readArgInfo(schema);
    flags.push(`--${name}`);
    if (!info.takesValue) flags.push(`--no-${name}`);
    if (info.alias !== undefined) {
      for (const short of aliasList(info.alias)) flags.push(`-${short}`);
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
export function assertRootCommandTree(root: AnyCommandDef): void {
  if (root.name === undefined) {
    throw new TypeError("The root command must define a name");
  }
  if (root.rootArgs !== undefined) {
    throw new TypeError("The root command cannot define rootArgs; define its options in args");
  }
  const rootLabel = commandLabel([], root);
  const rootFlags = new Set(optionFlags(root));
  const rootKeys = new Set(namedOptionKeys(root.args));
  const visit = (command: AnyCommandDef, path: readonly string[]): void => {
    if (command.args) {
      assertHybridArgsConstraint(command, Boolean(readPositionals(schemaShape(command.args))));
    }
    if (path.length > 0) {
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
    for (const [key, child] of Object.entries(command.subCommands ?? {})) {
      visit(child, [...path, key]);
    }
  };
  visit(root, []);
}

function define(def: AnyCommandDef): AnyCommandDef {
  return validateCommand(def);
}

export const defineCommand = define as DefineCommand<unknown>;

/**
 * Return `defineCommand` bound to invocation data of type `Data`.
 * Each `runCommand` or `runMain` call passes that value as `options.data`.
 * The command definition does not store it.
 * A parent accepts a child that expects `Data`, a supertype of `Data`, or `unknown`.
 * Pass `rootArgs` to type `ctx.rootArgs` from that schema.
 * Descendants' requirements are checked at `runCommand`, `runMain`, and `runTestCommand`.
 */
export function defineCommandWith<Data = unknown>(): DefineCommand<Data> {
  return define as DefineCommand<Data>;
}
