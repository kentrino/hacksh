import type { $ZodType } from "zod/v4/core";
import type { AnyCommandDef } from "./command.ts";
import { findCounterexample } from "./pipe-check-counter.ts";
import { proveInclusion } from "./pipe-check-inclusion.ts";
import { readPipeContract } from "./pipe.ts";

export type PipeIncompatibleReason =
  | "missing-output"
  | "missing-input"
  | "framing"
  | "empty-output"
  | "schema";

export type PipeIndeterminateReason = "not-pipe-command" | "opaque-schema" | "unproven";

/**
 * Result of `checkPipe`.
 * `compatible` and `incompatible` are proven; `indeterminate` means neither could be proven.
 */
export type PipeCheckResult =
  | { readonly status: "compatible" }
  | {
      readonly status: "incompatible";
      readonly reason: PipeIncompatibleReason;
      readonly path: readonly (string | number)[];
      readonly message: string;
    }
  | {
      readonly status: "indeterminate";
      readonly reason: PipeIndeterminateReason;
      readonly path: readonly (string | number)[];
      readonly message: string;
    };

function incompatible(
  reason: PipeIncompatibleReason,
  message: string,
  path: readonly (string | number)[] = [],
): PipeCheckResult {
  return { status: "incompatible", reason, path, message };
}

function indeterminate(
  reason: PipeIndeterminateReason,
  message: string,
  path: readonly (string | number)[] = [],
): PipeCheckResult {
  return { status: "indeterminate", reason, path, message };
}

function compareSchemas(upstream: $ZodType, downstream: $ZodType): PipeCheckResult {
  const failure = proveInclusion(upstream, downstream);
  if (failure === undefined) return { status: "compatible" };
  const counter = findCounterexample(upstream, downstream);
  if (counter?.kind === "found") return incompatible("schema", counter.message, counter.path);
  if (counter?.kind === "blocked") {
    return indeterminate("opaque-schema", counter.message, counter.path);
  }
  return indeterminate(failure.reason, failure.message, failure.path);
}

/**
 * Check whether `upstream`'s stdout can feed `downstream`'s stdin, from their pipe contracts alone.
 * Runs no command, getter, or Zod parser.
 */
export function checkPipe(upstream: AnyCommandDef, downstream: AnyCommandDef): PipeCheckResult {
  const up = readPipeContract(upstream);
  const down = readPipeContract(downstream);
  if (up === undefined || down === undefined) {
    const which = up === undefined ? "upstream" : "downstream";
    return indeterminate(
      "not-pipe-command",
      `The ${which} command was not defined with definePipeCommand`,
    );
  }
  if (up.output === undefined) {
    return incompatible("missing-output", "The upstream command declares no `output`");
  }
  if (down.input === undefined) {
    return incompatible("missing-input", "The downstream command declares no `input`");
  }
  if (up.output.framing === "jsonLines" && down.input.framing === "json") {
    return incompatible(
      "framing",
      "Upstream writes JSON Lines, but downstream reads one JSON value",
    );
  }
  if (up.output.framing === "json" && up.output.empty && down.input.framing === "json") {
    return incompatible(
      "empty-output",
      "Upstream may exit without output, but downstream rejects empty input",
    );
  }
  return compareSchemas(up.output.schema, down.input.schema);
}
