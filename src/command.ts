import type { output } from "zod/v4/core";
import type { Output } from "./command-output.ts";
import type { Exec } from "./exec.ts";
import type { Logger } from "./logger.ts";
import type { Prompter } from "./prompts.ts";
import { aliasList, kebabCase } from "./options.ts";
import {
  isArrayInput,
  namedOptionForm,
  unsupportedNamedOptionPhrase,
  POSITIONALS_KEY,
  readArgInfo,
  readPositionals,
  schemaShape,
  type ArgsSchema,
  type EmptyArgs,
} from "./schema.ts";

export interface CommandContext<S extends ArgsSchema, Data = unknown, Parent = unknown> {
  command: CommandDef<S>;
  args: output<S>;
  /** Named options parsed for every ancestor, outermost first. `{}` at the root. */
  parentArgs: Parent;
  input: {
    argv: string[];
    unknown: string[];
    passthrough: string[];
  };
  output: Output;
  logger: Logger;
  prompt: Prompter;
  exec: Exec;
  signal: AbortSignal;
  data: Data;
}

/** Named options of a command schema. Positional arguments stay on `args`. */
type ResolvedParentNamedArgs<S extends ArgsSchema> = Omit<output<S>, typeof POSITIONALS_KEY>;

export interface CommandDef<
  S extends ArgsSchema = EmptyArgs,
  Children extends Record<string, AnyCommandDef> = Record<string, AnyCommandDef>,
  in Data = unknown,
  in Parent = unknown,
> {
  name?: string;
  version?: string;
  description?: string;
  hidden?: boolean;
  /** Keep unknown options and excess positionals in input.unknown. Inherits from the parent; defaults to false. */
  allowUnknownArgs?: boolean;
  args?: S;
  subCommands?: Children;
  run?(context: CommandContext<S, Data, Parent>): number | void | Promise<number | void>;
}

export type AnyCommandDef = CommandDef<ArgsSchema, Record<string, any>, any, any>;

type ChildCommand<Data, Parent> = CommandDef<
  ArgsSchema,
  Record<string, AnyCommandDef>,
  Data,
  Parent
>;

export interface DefineCommand<Data, ParentArgs = unknown> {
  <
    S extends ArgsSchema = EmptyArgs,
    Children extends Record<string, ChildCommand<Data, ParentArgs & ResolvedParentNamedArgs<S>>> =
      {},
  >(
    def: CommandDef<S, Children, Data, ParentArgs>,
  ): NoInfer<CommandDef<S, Children, Data, ParentArgs>>;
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

function validateCommand<
  S extends ArgsSchema,
  Children extends Record<string, AnyCommandDef>,
  Data,
  Parent,
>(def: CommandDef<S, Children, Data, Parent>): NoInfer<CommandDef<S, Children, Data, Parent>> {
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
  const shape = def.args ? schemaShape(def.args) : {};
  const positionals = readPositionals(shape);

  if (positionals) {
    let sawOptional = false;
    for (const { schema, label } of positionals.items) {
      const info = readArgInfo(schema);
      if (info.alias !== undefined || info.env !== undefined || info.valueName !== undefined) {
        throw new TypeError(
          `Positional argument \`${label}\` cannot have alias, env, or valueName metadata`,
        );
      }
      if (isArrayInput(schema)) {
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
      if (info.alias !== undefined || info.env !== undefined || info.valueName !== undefined) {
        throw new TypeError(
          `Positional argument \`${positionals.rest.label}\` cannot have alias, env, or valueName metadata`,
        );
      }
    }
    if (def.subCommands && Object.keys(def.subCommands).length > 0) {
      throw new TypeError("A command cannot define both positional arguments and subcommands");
    }
  }

  const usedAliases = new Set<string>();
  for (const [key, schema] of Object.entries(shape)) {
    const options = readArgInfo(schema);
    if (key === POSITIONALS_KEY) {
      if (
        options.alias !== undefined ||
        options.env !== undefined ||
        options.valueName !== undefined
      ) {
        throw new TypeError("Positional arguments cannot have alias, env, or valueName metadata");
      }
      continue;
    }
    const form = namedOptionForm(schema);
    if (form === undefined) {
      throw new TypeError(`Option \`${key}\` cannot use ${unsupportedNamedOptionPhrase(schema)}`);
    }
    if (options.env !== undefined) {
      if (options.env === "") {
        throw new TypeError(`Environment variable name for \`${key}\` cannot be empty`);
      }
      if (form.repeatable) {
        throw new TypeError(
          `Option \`${key}\` cannot use an environment variable because it accepts an array`,
        );
      }
      if (form.json) {
        throw new TypeError(
          `Option \`${key}\` cannot use an environment variable because it accepts an object`,
        );
      }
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

  assertAncestorOptionCollisions(def, new Map(), []);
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

function claimOptionFlags(
  command: AnyCommandDef,
  label: string,
  inherited: ReadonlyMap<string, string>,
): Map<string, string> {
  const claimed = new Map(inherited);
  for (const flag of optionFlags(command)) {
    const previous = inherited.get(flag);
    if (previous !== undefined) {
      throw new TypeError(
        `Option \`${flag}\` on \`${label}\` collides with \`${flag}\` on \`${previous}\``,
      );
    }
    claimed.set(flag, label);
  }
  return claimed;
}

function assertAncestorOptionCollisions(
  command: AnyCommandDef,
  inherited: ReadonlyMap<string, string>,
  path: readonly string[],
): void {
  const claimed = claimOptionFlags(command, commandLabel(path, command), inherited);
  for (const [key, child] of Object.entries(command.subCommands ?? {})) {
    assertAncestorOptionCollisions(child, claimed, [...path, key]);
  }
}

/** Reject ancestor and descendant option collisions along one resolved route. */
export function assertRouteOptionCollisions(
  segments: readonly { command: AnyCommandDef; path: readonly string[] }[],
): void {
  let inherited = new Map<string, string>();
  for (const segment of segments) {
    inherited = claimOptionFlags(
      segment.command,
      commandLabel(segment.path, segment.command),
      inherited,
    );
  }
}

export function defineCommand<
  S extends ArgsSchema = EmptyArgs,
  Children extends Record<string, ChildCommand<unknown, ResolvedParentNamedArgs<S>>> = {},
>(def: CommandDef<S, Children, unknown>): NoInfer<CommandDef<S, Children, unknown>> {
  return validateCommand(def);
}

/**
 * Return `defineCommand` bound to invocation data of type `Data`.
 * Each `runCommand` or `runMain` call passes that value as `options.data`.
 * The command definition does not store it.
 * A parent accepts a child that expects `Data`, a supertype of `Data`, or `unknown`.
 * `ParentArgs` is the named options this command reads from its ancestors.
 * Each child must accept `ParentArgs` plus this command's own named options.
 */
export function defineCommandWith<Data = unknown, ParentArgs = unknown>(): DefineCommand<
  Data,
  ParentArgs
> {
  return (def) => validateCommand(def);
}
