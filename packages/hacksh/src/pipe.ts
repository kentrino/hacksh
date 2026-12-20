import type { input, output } from "zod/v4/core";
import {
  validateCommand,
  type AnyCommandDef,
  type BaseCommandContext,
  type BubbledRoot,
  type ChildCommand,
  type CommandBody,
  type DefinedCommand,
  type ResolvedRootNamedArgs,
} from "./command.ts";
import type { ArgsSchema, EmptyArgs } from "@hacksh/schema";
import {
  readPipeEnd,
  type PipeContract,
  type PipeEnd,
  type PipeJson,
  type PipeJsonLines,
} from "@hacksh/pipe";

export {
  pipe,
  type PipeContract,
  type PipeEnd,
  type PipeJson,
  type PipeJsonLines,
} from "@hacksh/pipe";

type PipeRun = (context: BaseCommandContext<ArgsSchema, any, any> & object) => unknown;

interface PipeCommandEntry {
  readonly contract: PipeContract;
  readonly run: PipeRun;
  readonly guard: () => never;
}

const pipeEntry = Symbol("hacksh.pipe");

interface PipeTaggedCommand extends AnyCommandDef {
  [pipeEntry]?: PipeCommandEntry;
}

function readPipeEntry(command: AnyCommandDef): PipeCommandEntry | undefined {
  return (command as PipeTaggedCommand)[pipeEntry];
}

/** The pipe contract of a command made by `definePipeCommand`, or `undefined` for other commands. */
export function readPipeContract(command: AnyCommandDef): PipeContract | undefined {
  return readPipeEntry(command)?.contract;
}

/**
 * The pipe contract and handler of a command made by `definePipeCommand`, or `undefined` for
 * other commands. Throws `TypeError` if `command.run` was replaced after definition.
 */
export function readPipeCommand(command: AnyCommandDef): PipeCommandEntry | undefined {
  const entry = readPipeEntry(command);
  if (entry === undefined) return undefined;
  if (command.run !== entry.guard) {
    throw new TypeError(
      "Pipe command `run` cannot be replaced directly; redefine the command with definePipeCommand or definePipeCommandWith",
    );
  }
  return entry;
}

export type PipeInput<E> =
  E extends PipeJson<infer S>
    ? output<S>
    : E extends PipeJsonLines<infer S>
      ? AsyncIterable<output<S>>
      : never;

export type PipeEmit<E> = E extends PipeEnd<infer S> ? (value: input<S>) => Promise<void> : never;

/**
 * Context of a pipe command. It has no `output`, `stdin`, `prompt`, or `showUsage`.
 * `input` exists when the command declares `input`, and `emit` when it declares `output`.
 */
export type PipeCommandContext<S extends ArgsSchema, Data, Root, In, Out> = BaseCommandContext<
  S,
  Data,
  Root
> &
  ([In] extends [PipeEnd] ? { input: PipeInput<In> } : {}) &
  ([Out] extends [PipeEnd] ? { emit: PipeEmit<Out> } : {});

declare const pipeEnds: unique symbol;

/** Type-level record of the ends a pipe command declares. Nothing exists at runtime. */
export interface PipeEnds<In, Out> {
  readonly [pipeEnds]?: { readonly input: In; readonly output: Out };
}

type PipeBody<
  S extends ArgsSchema,
  Children extends Record<string, AnyCommandDef>,
  Data,
  Root,
  Name extends string | undefined,
  In,
  Out,
> = Omit<CommandBody<S, Children, Data, Root, Name>, "run"> & {
  input?: In;
  output?: Out;
  /** Return nothing for exit code 0, or an integer exit code from 0 to 255. */
  run(context: PipeCommandContext<S, Data, Root, In, Out>): number | void | Promise<number | void>;
};

export interface DefinePipeCommand<Data> {
  <
    RootSchema extends ArgsSchema,
    S extends ArgsSchema = EmptyArgs,
    Children extends Record<string, ChildCommand<Data>> = {},
    Name extends string | undefined = undefined,
    In extends PipeEnd | undefined = undefined,
    Out extends PipeEnd | undefined = undefined,
  >(
    def: PipeBody<S, Children, Data, ResolvedRootNamedArgs<RootSchema>, Name, In, Out> & {
      rootArgs: RootSchema;
    },
  ): NoInfer<
    DefinedCommand<S, Children, Data, BubbledRoot<RootSchema, Children>, Name> & {
      rootArgs: RootSchema;
    } & PipeEnds<In, Out>
  >;
  <
    S extends ArgsSchema = EmptyArgs,
    Children extends Record<string, ChildCommand<Data>> = {},
    Name extends string | undefined = undefined,
    In extends PipeEnd | undefined = undefined,
    Out extends PipeEnd | undefined = undefined,
  >(
    def: PipeBody<S, Children, Data, unknown, Name, In, Out> & { rootArgs?: undefined },
  ): NoInfer<
    DefinedCommand<S, Children, Data, BubbledRoot<undefined, Children>, Name> & {
      rootArgs?: undefined;
    } & PipeEnds<In, Out>
  >;
}

function runOutsideInvocation(): never {
  throw new TypeError("Pipe commands must run through runCommand, runMain, or runTestCommand");
}

function definePipe(def: Record<string, unknown>): AnyCommandDef {
  const input = readPipeEnd(def, "input");
  const output = readPipeEnd(def, "output");
  const run = def.run;
  if (typeof run !== "function") throw new TypeError("Pipe command `run` must be a function");
  const rest: Record<PropertyKey, unknown> = { ...def };
  delete rest.input;
  delete rest.output;
  delete rest[pipeEntry];
  const guard = (): never => runOutsideInvocation();
  const command = validateCommand<AnyCommandDef>({ ...rest, run: guard });
  const contract: PipeContract = Object.freeze({
    ...(input === undefined ? {} : { input }),
    ...(output === undefined ? {} : { output }),
  });
  (command as PipeTaggedCommand)[pipeEntry] = Object.freeze({
    contract,
    run: run as PipeRun,
    guard,
  });
  return command;
}

/**
 * Define a command that reads `input` from stdin and writes `output` to stdout as JSON.
 * It returns a regular command definition that fits in `subCommands` and runs through
 * `runCommand`, `runMain`, and `runTestCommand`.
 */
export const definePipeCommand = definePipe as unknown as DefinePipeCommand<unknown>;

/** Return `definePipeCommand` bound to invocation data of type `Data`, like `defineCommandWith`. */
export function definePipeCommandWith<Data = unknown>(): DefinePipeCommand<Data> {
  return definePipe as unknown as DefinePipeCommand<Data>;
}
