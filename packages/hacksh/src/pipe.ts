import type { $ZodType, input, output } from "zod/v4/core";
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

/** One JSON value on stdin or stdout. */
export interface PipeJson<S extends $ZodType = $ZodType> {
  readonly framing: "json";
  readonly schema: S;
  /** On output, allow a successful exit without emitting the value. */
  readonly empty: boolean;
}

/** One compact JSON value per line on stdin or stdout. */
export interface PipeJsonLines<S extends $ZodType = $ZodType> {
  readonly framing: "jsonLines";
  readonly schema: S;
}

export type PipeEnd<S extends $ZodType = $ZodType> = PipeJson<S> | PipeJsonLines<S>;

function isZodSchema(value: unknown): value is $ZodType {
  return typeof value === "object" && value !== null && "_zod" in value;
}

function assertZodSchema(schema: unknown): void {
  if (!isZodSchema(schema)) throw new TypeError("Pipe schema must be a Zod schema");
}

/** Describe the stdin or stdout format of a pipe command. */
export const pipe: {
  json<S extends $ZodType>(schema: S, options?: { empty?: boolean }): PipeJson<S>;
  jsonLines<S extends $ZodType>(schema: S): PipeJsonLines<S>;
} = Object.freeze({
  json<S extends $ZodType>(schema: S, options?: { empty?: boolean }): PipeJson<S> {
    assertZodSchema(schema);
    if (options !== undefined && (typeof options !== "object" || options === null)) {
      throw new TypeError("Pipe json options must be an object");
    }
    const empty = options?.empty ?? false;
    if (typeof empty !== "boolean")
      throw new TypeError("Pipe json option `empty` must be a boolean");
    return Object.freeze({ framing: "json", schema, empty });
  },
  jsonLines<S extends $ZodType>(schema: S): PipeJsonLines<S> {
    assertZodSchema(schema);
    return Object.freeze({ framing: "jsonLines", schema });
  },
});

export interface PipeContract {
  readonly input?: PipeEnd;
  readonly output?: PipeEnd;
}

type PipeRun = (context: BaseCommandContext<ArgsSchema, any, any> & object) => unknown;

interface PipeCommandEntry {
  readonly contract: PipeContract;
  readonly run: PipeRun;
}

const pipeCommands = new WeakMap<AnyCommandDef, PipeCommandEntry>();

/** The pipe contract of a command made by `definePipeCommand`, or `undefined` for other commands. */
export function readPipeContract(command: AnyCommandDef): PipeContract | undefined {
  return pipeCommands.get(command)?.contract;
}

/** The `run` a pipe command was defined with. */
export function readPipeRun(command: AnyCommandDef): PipeRun | undefined {
  return pipeCommands.get(command)?.run;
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

function isPipeEnd(value: unknown): value is PipeEnd {
  if (typeof value !== "object" || value === null) return false;
  const end = value as { framing?: unknown; schema?: unknown; empty?: unknown };
  if (!isZodSchema(end.schema)) return false;
  if (end.framing === "jsonLines") return true;
  return end.framing === "json" && typeof end.empty === "boolean";
}

function readPipeEnd(def: Record<string, unknown>, key: "input" | "output"): PipeEnd | undefined {
  const end = def[key];
  if (end === undefined) return undefined;
  if (!isPipeEnd(end)) {
    throw new TypeError(`Pipe command \`${key}\` must be created by pipe.json or pipe.jsonLines`);
  }
  return end;
}

function runOutsideInvocation(): never {
  throw new TypeError("Pipe commands must run through runCommand, runMain, or runTestCommand");
}

function definePipe(def: Record<string, unknown>): AnyCommandDef {
  const input = readPipeEnd(def, "input");
  const output = readPipeEnd(def, "output");
  const run = def.run;
  if (typeof run !== "function") throw new TypeError("Pipe command `run` must be a function");
  const rest: Record<string, unknown> = { ...def };
  delete rest.input;
  delete rest.output;
  const command = validateCommand<AnyCommandDef>({ ...rest, run: runOutsideInvocation });
  const contract: PipeContract = Object.freeze({
    ...(input === undefined ? {} : { input }),
    ...(output === undefined ? {} : { output }),
  });
  pipeCommands.set(command, { contract, run: run as PipeRun });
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
