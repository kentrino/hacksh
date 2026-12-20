import type { output } from "zod/v4/core";
import {
  assertRootCommandTree,
  assertValidCommandName,
  findSubcommand,
  resolveCommandPath,
  validateCommand,
  type CommandSpec,
  type RawArgs,
  type ResolvedRootNamedArgs,
} from "@hacksh/parser";
import type { Printer, PrintStream } from "@hacksh/plain-printer";
import type { Exec, Prompter, Stdin, WaitOptions } from "@hacksh/runtime";
import type { ArgsSchema, EmptyArgs } from "@hacksh/schema";
import type { Output } from "./command-output.ts";
import { withCompletionSupport } from "./completion.ts";
import type { Logger } from "@hacksh/logging";
import type { AppPaths } from "@hacksh/config";

export {
  assertRootCommandTree,
  assertValidCommandName,
  findSubcommand,
  resolveCommandPath,
  validateCommand,
  type RawArgs,
  type ResolvedRootNamedArgs,
};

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

type SchemaRoot<Schema> = [Schema] extends [ArgsSchema] ? ResolvedRootNamedArgs<Schema> : unknown;

export interface CommandDef<
  S extends ArgsSchema = EmptyArgs,
  Children extends Record<string, AnyCommandDef> = Record<string, AnyCommandDef>,
  in Data = unknown,
  in Root = unknown,
> extends CommandSpec<S, Children> {
  name?: string;
  /** Alternative names for this command when registered under a parent's `subCommands`. Ignored on the root command. */
  alias?: string | readonly string[];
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
  /** Interactively pick subcommands and prompt for arguments when none are given on a TTY. Inherits from the parent; defaults to true. */
  autoPrompt?: boolean;
  /** On the root command, opt in to built-in zsh shell completion (`completion install`, `completion zsh`, and hidden `__complete`). */
  completion?: boolean;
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

function define(def: AnyCommandDef): AnyCommandDef {
  return withCompletionSupport(validateCommand(def));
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
