import { safeParseAsync } from "zod/v4/core";
import type { BaseCommandContext } from "./command.ts";
import { HackshError, issuesFromZod } from "./errors.ts";
import type { PipeContract, PipeEnd, readPipeRun } from "./pipe.ts";
import { createPipeSink, type PipeSink } from "./pipe-sink.ts";
import type { OutputWriter } from "@hacksh/printer";
import type { ArgsSchema } from "@hacksh/schema";
import type { Stdin } from "@hacksh/runtime";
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
  /** The invocation's own signal, without the downstream disconnection. */
  signal: AbortSignal;
  /** Aborted with the `disconnected` error when the downstream reader goes away. */
  brokenPipe: AbortController;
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
    if (sink.disconnect !== undefined) throw sink.disconnect;
    if (end.framing === "json" && claimed) {
      throw new HackshError("A json pipe output can be emitted only once", {
        kind: "pipe",
        reason: "duplicate",
      });
    }
    const parsed = await safeParseAsync(end.schema, value);
    if (!parsed.success) {
      throw new HackshError("Emitted value does not match the output schema", {
        kind: "pipe",
        reason: "invalid-value",
        issues: issuesFromZod(parsed.error.issues),
      });
    }
    const serialized = stringifyStrictJson(parsed.data);
    if (!serialized.ok) {
      throw new HackshError(
        `Emitted value is not JSON-serializable at ${formatPath(serialized.path)}: ${serialized.message}`,
        { kind: "pipe", reason: "not-serializable" },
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
          new HackshError("Cannot emit after the command finished", {
            kind: "pipe",
            reason: "closed",
          }),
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
      try {
        await sink.close();
      } catch (error) {
        if (!failed) {
          failed = true;
          failure = error;
        }
      }
      return { failed, failure, delivered };
    },
  };
}

/** Whether `error` came from the disconnection: a rejected emit or an interruption by it. */
function causedBy(error: unknown, disconnect: HackshError): boolean {
  if (error instanceof HackshError && error.detail.kind === "exec") {
    return error.detail.result.reason === "aborted";
  }
  for (let current = error, depth = 0; depth < 8; depth += 1) {
    if (current === disconnect) return true;
    if (
      current instanceof HackshError &&
      current.detail.kind === "pipe" &&
      current.detail.reason === "disconnected"
    ) {
      return true;
    }
    if (typeof current !== "object" || current === null) return false;
    current = (current as { cause?: unknown }).cause;
  }
  return false;
}

/**
 * Read declared input, call the pipe command's `run` with `input` and `emit`, and settle its
 * output. Returns what `run` returned.
 *
 * When the downstream reader went away and the invocation was not interrupted, an exit code of
 * 0 or a throw caused by the disconnection ends `jsonLines` output with 0 and fails `json`
 * output with the `disconnected` error. An explicit nonzero exit code and other errors stay.
 */
export async function runPipeCommand(invocation: PipeInvocation): Promise<unknown> {
  const { contract, base, stdin, signal } = invocation;
  const context: Record<string, unknown> = base as unknown as Record<string, unknown>;
  if (contract.input !== undefined) {
    const { schema } = contract.input;
    context.input =
      contract.input.framing === "json"
        ? await stdin!.readJson(schema)
        : stdin!.readJsonLines(schema);
  }
  const { records } = invocation;
  const sink =
    contract.output === undefined
      ? undefined
      : createPipeSink(invocation.stdout, {
          signal,
          onDisconnect: (error) => invocation.brokenPipe.abort(error),
          ...(records === undefined
            ? {}
            : { onWritten: (line: string) => records.push(JSON.parse(line)) }),
        });
  const emitter = sink === undefined ? undefined : createEmitter(contract.output!, sink);
  if (emitter !== undefined) context.emit = (value: unknown) => emitter.emit(value);

  let result: unknown;
  let threw = false;
  let thrown: unknown;
  try {
    result = await invocation.run(base);
  } catch (error) {
    threw = true;
    thrown = error;
  }
  const settled = await emitter?.close();
  const disconnect = sink?.disconnect;
  const explicitExit = !threw && result !== undefined && result !== 0;
  if (disconnect !== undefined && !signal.aborted) {
    if (threw && !causedBy(thrown, disconnect)) throw thrown;
    if (explicitExit) return result;
    if (!threw && settled!.failed && !causedBy(settled!.failure, disconnect)) {
      throw settled!.failure;
    }
    if (contract.output!.framing === "json") throw disconnect;
    return 0;
  }
  // An interruption that came first keeps the regular abort path.
  const interrupted = (error: unknown): unknown =>
    disconnect !== undefined && causedBy(error, disconnect) ? signal.reason : error;
  if (threw) throw interrupted(thrown);
  // An explicit nonzero exit code wins over emit failures and a missing json value.
  if (settled === undefined || explicitExit) return result;
  if (settled.failed) throw interrupted(settled.failure);
  const output = contract.output!;
  if (output.framing === "json" && !output.empty && settled.delivered === 0) {
    throw new HackshError("The command finished without emitting its json output", {
      kind: "pipe",
      reason: "missing",
    });
  }
  return result;
}
