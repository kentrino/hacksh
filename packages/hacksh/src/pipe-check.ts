import type { $brand, input, output } from "zod/v4/core";
import type { AnyCommandDef } from "./command.ts";
import type { PipeEnd, PipeEnds } from "./pipe.ts";

type ExactEqual<A, B> =
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;

type InSeen<T, Seen extends readonly unknown[]> = Seen extends readonly [infer Head, ...infer Tail]
  ? ExactEqual<T, Head> extends true
    ? true
    : InSeen<T, Tail>
  : false;

type ExplicitKeys<T> = {
  [K in keyof T as string extends K
    ? never
    : number extends K
      ? never
      : symbol extends K
        ? never
        : K]: T[K];
};

type HasZodBrand<T> = typeof $brand extends keyof T
  ? T[typeof $brand] extends Record<PropertyKey, true>
    ? true
    : false
  : false;

type NonBrandKeys<T> = HasZodBrand<T> extends true ? Exclude<keyof T, typeof $brand> : keyof T;

type StrictJsonMismatch<T, Seen extends readonly unknown[] = []> = 0 extends 1 & T
  ? true
  : [T] extends [never]
    ? never
    : T extends string | number | boolean | null
      ? never
      : T extends (...args: never[]) => unknown
        ? true
        : T extends abstract new (...args: never[]) => unknown
          ? true
          : Seen["length"] extends 16
            ? never
            : T extends readonly unknown[]
              ? InSeen<T, Seen> extends true
                ? never
                : [Exclude<NonBrandKeys<T>, keyof unknown[] | `${number}`>] extends [never]
                  ? StrictJsonMismatch<T[number], [...Seen, T]>
                  : true
              : T extends object
                ? ExactEqual<T, object> extends true
                  ? true
                  : InSeen<T, Seen> extends true
                    ? never
                    : "toJSON" extends keyof ExplicitKeys<T>
                      ? true
                      : HasZodBrand<T> extends true
                        ? [NonBrandKeys<T>] extends [never]
                          ? true
                          : [Extract<NonBrandKeys<T>, symbol>] extends [never]
                            ? {
                                [K in NonBrandKeys<T>]-?: StrictJsonMismatch<
                                  Exclude<T[K], undefined>,
                                  [...Seen, T]
                                >;
                              }[NonBrandKeys<T>]
                            : true
                        : [Extract<keyof T, symbol>] extends [never]
                          ? {
                              [K in keyof T]-?: StrictJsonMismatch<
                                Exclude<T[K], undefined>,
                                [...Seen, T]
                              >;
                            }[keyof T]
                          : true
                : true;

type EndMismatch<Out, In> = Out extends PipeEnd
  ? In extends PipeEnd
    ? [Out["framing"], In["framing"]] extends ["jsonLines", "json"]
      ? { error: "upstream jsonLines output cannot feed a downstream json input" }
      : [StrictJsonMismatch<output<Out["schema"]>>] extends [never]
        ? [output<Out["schema"]>] extends [input<In["schema"]>]
          ? never
          : { error: "upstream output is not assignable to downstream input" }
        : { error: "upstream output cannot be serialized as strict JSON" }
    : { error: "downstream command declares no input" }
  : { error: "upstream command declares no output" };

/** Distributes over unions, so every possible pair has to fit. `never` when all of them do. */
type CommandMismatch<Up, Down> =
  Up extends PipeEnds<any, infer Out>
    ? Down extends PipeEnds<infer In, any>
      ? EndMismatch<Out, In>
      : { error: "downstream is not a pipe command" }
    : { error: "upstream is not a pipe command" };

/** `unknown` when `Up` can feed `Down`, otherwise a type whose `error` says why not. */
type PipeMismatch<Up, Down> = [CommandMismatch<Up, Down>] extends [never]
  ? unknown
  : CommandMismatch<Up, Down>;

/**
 * Check at compile time that `upstream | downstream` agrees on framing, strict-JSON
 * wire serializability, and record type. A pair that does not fit is a type error on
 * `downstream`. Nothing happens at runtime.
 *
 * Upstream output types that cannot be proven serializable as strict JSON (`Date`,
 * `bigint`, `symbol`, `function`, top-level or array-element `undefined`, objects with
 * `toJSON` or non-brand symbol keys, `Map`, `Set`, `RegExp`, `any`, `unknown`, bare
 * `object`, `z.looseObject(...)`, etc. — including nested in arrays/objects or as part
 * of a union) fail the check. Convert non-JSON values explicitly on the upstream schema
 * or narrow open types to `z.json()` before piping, for example:
 *
 * ```ts
 * // Before: z.date() -> z.date() (rejected at compile time and runtime)
 * // After:  z.date().transform((d) => d.toISOString()) -> z.string()
 * //
 * // Before: z.unknown() -> z.unknown()
 * // After:  z.json() -> z.json()
 * ```
 *
 * Runtime-only properties cannot be verified at compile time and are still checked by
 * `stringifyStrictJson` and Zod at runtime:
 * - non-finite numbers (`NaN`, `Infinity`, `-Infinity`)
 * - circular references, sparse arrays, getters/accessor properties
 * - class instances or `Array` subclasses that are structurally identical to plain
 *   objects or arrays, and non-plain prototypes
 * - structures nested deeper than 16 levels
 * - Zod value constraints (`.min()`, `.refine()`, `z.strictObject()`), coercion,
 *   arbitrary transforms, and `{ empty: true }`
 */
export function checkPipe<Up extends AnyCommandDef, Down extends AnyCommandDef>(
  upstream: Up,
  downstream: Down & PipeMismatch<Up, Down>,
): void;
export function checkPipe(): void {}
