import type { input, output } from "zod/v4/core";
import type { AnyCommandDef } from "./command.ts";
import type { PipeEnd, PipeEnds } from "./pipe.ts";

type EndMismatch<Out, In> = Out extends PipeEnd
  ? In extends PipeEnd
    ? [Out["framing"], In["framing"]] extends ["jsonLines", "json"]
      ? { error: "upstream jsonLines output cannot feed a downstream json input" }
      : [output<Out["schema"]>] extends [input<In["schema"]>]
        ? never
        : { error: "upstream output is not assignable to downstream input" }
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
 * Check at compile time that `upstream | downstream` agrees on framing and record type.
 * A pair that does not fit is a type error on `downstream`. Nothing happens at runtime.
 */
export function checkPipe<Up extends AnyCommandDef, Down extends AnyCommandDef>(
  upstream: Up,
  downstream: Down & PipeMismatch<Up, Down>,
): void;
export function checkPipe(): void {}
