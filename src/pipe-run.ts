import { safeParseAsync } from "zod/v4/core";
import type { BaseCommandContext } from "./command.ts";
import { HackshPipeError, issuesFromZod } from "./errors.ts";
import type { PipeContract, PipeEnd, readPipeRun } from "./pipe.ts";
import { createPipeSink, type PipeSink } from "./pipe-sink.ts";
import type { OutputWriter } from "./printer.ts";
import type { ArgsSchema } from "./schema.ts";
import type { Stdin } from "./stdin.ts";
import { stringifyStrictJson } from "./strict-json.ts";

export interface PipeInvocation {
  contract: PipeContract;
  run: NonNullable<ReturnType<typeof readPipeRun>>;
  /** Shared context fields. `input` and `emit` are added to this object. */
  base: BaseCommandContext<ArgsSchema, unknown, unknown>;
  /** Set when the contract declares `input`. */
  stdin: Stdin | undefined;
  stdout: OutputWriter;
  /** Receives the wire value of each written record when set. */
  records?: unknown[];
}

function formatPath(path: readonly (string | number)[]): string {
  return path.length === 0 ? "the value" : `\`${path.join(".")}\``;
}

interface Emitter {
  emit(value: unknown): Promise<void>;
  /** Reject later emits, wait for pending ones, and return the first failure. */
  close(): Promise<{ failed: boolean; failure: unknown; delivered: number }>;
}

function createEmitter(end: PipeEnd, sink: PipeSink): Emitter {
  let tail: Promise<void> = Promise.resolve();
  let claimed = false;
  let delivered = 0;
  let closed = false;
  let failed = false;
  let failure: unknown;

  const deliver = async (value: unknown): Promise<void> => {
    if (end.framing === "json" && claimed) {
      throw new HackshPipeError("A json pipe output can be emitted only once", {
        reason: "duplicate",
      });
    }
    const parsed = await safeParseAsync(end.schema, value);
    if (!parsed.success) {
      throw new HackshPipeError("Emitted value does not match the output schema", {
        reason: "invalid-value",
        issues: issuesFromZod(parsed.error.issues),
      });
    }
    const serialized = stringifyStrictJson(parsed.data);
    if (!serialized.ok) {
      throw new HackshPipeError(
        `Emitted value is not JSON-serializable at ${formatPath(serialized.path)}: ${serialized.message}`,
        { reason: "not-serializable" },
      );
    }
    claimed = true;
    await sink.write(`${serialized.text}\n`);
    delivered += 1;
  };

  return {
    emit(value) {
      if (closed) {
        return Promise.reject(
          new HackshPipeError("Cannot emit after the command finished", { reason: "closed" }),
        );
      }
      const task = tail
        .then(() => deliver(value))
        .catch((error: unknown) => {
          if (!failed) {
            failed = true;
            failure = error;
          }
          throw error;
        });
      // Keeps emits in call order and marks a failure handled; it is reported when `run` ends.
      tail = task.then(
        () => {},
        () => {},
      );
      return task;
    },
    async close() {
      closed = true;
      await tail;
      return { failed, failure, delivered };
    },
  };
}

/**
 * Read declared input, call the pipe command's `run` with `input` and `emit`, and settle its
 * output. Returns what `run` returned.
 */
export async function runPipeCommand(invocation: PipeInvocation): Promise<unknown> {
  const { contract, base, stdin } = invocation;
  const context: Record<string, unknown> = base as unknown as Record<string, unknown>;
  if (contract.input !== undefined) {
    const { schema } = contract.input;
    context.input =
      contract.input.framing === "json"
        ? await stdin!.readJson(schema)
        : stdin!.readJsonLines(schema);
  }
  const { records } = invocation;
  const emitter =
    contract.output === undefined
      ? undefined
      : createEmitter(
          contract.output,
          createPipeSink(
            invocation.stdout,
            records === undefined
              ? {}
              : { onWritten: (line: string) => records.push(JSON.parse(line)) },
          ),
        );
  if (emitter !== undefined) context.emit = (value: unknown) => emitter.emit(value);

  let result: unknown;
  let settled: Awaited<ReturnType<Emitter["close"]>> | undefined;
  try {
    result = await invocation.run(base);
  } finally {
    settled = await emitter?.close();
  }
  // An explicit nonzero exit code wins over emit failures and a missing json value.
  if (settled === undefined || (result !== undefined && result !== 0)) return result;
  if (settled.failed) throw settled.failure;
  const output = contract.output!;
  if (output.framing === "json" && !output.empty && settled.delivered === 0) {
    throw new HackshPipeError("The command finished without emitting its json output", {
      reason: "missing",
    });
  }
  return result;
}
