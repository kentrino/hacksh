import { HackshError } from "@hacksh/errors";
import type { OutputWriter } from "@hacksh/plain-printer";

export interface PipeSinkOptions {
  /** Called with each line after it was written successfully. */
  onWritten?: (line: string) => void;
  /** Ends a wait for `'drain'` or for accepted lines with its reason. */
  signal?: AbortSignal;
  /** Called once when the downstream reader goes away. */
  onDisconnect?: (error: HackshError) => void;
}

/** Writes pipe records straight to stdout, bypassing the printer and the terminal lock. */
export interface PipeSink {
  /** Write one line. Rejects with `HackshError` (`detail.kind === "pipe"`) when the write fails. */
  write(line: string): Promise<void>;
  /** Wait until accepted lines are written, then stop listening to stdout if none failed. */
  close(): Promise<void>;
  /** The `disconnected` error once the downstream reader has gone away. */
  readonly disconnect: HackshError | undefined;
}

type StreamListener = (...args: unknown[]) => void;

/** A Node.js-style writable stream. */
interface EventOutput {
  write(text: string, callback: (error?: unknown) => void): unknown;
  on(event: string, listener: StreamListener): unknown;
  once(event: string, listener: StreamListener): unknown;
  removeListener(event: string, listener: StreamListener): unknown;
}

function isEventOutput(stdout: OutputWriter): stdout is OutputWriter & EventOutput {
  const candidate = stdout as Partial<Record<"on" | "once" | "removeListener", unknown>>;
  return (
    typeof candidate.on === "function" &&
    typeof candidate.once === "function" &&
    typeof candidate.removeListener === "function"
  );
}

function isBrokenPipe(error: unknown): boolean {
  return (
    typeof error === "object" && error !== null && (error as { code?: unknown }).code === "EPIPE"
  );
}

function writeError(cause: unknown): HackshError {
  return new HackshError(
    "Failed to write a pipe record to standard output",
    { kind: "pipe", reason: "write-error" },
    { cause },
  );
}

function disconnected(cause?: unknown): HackshError {
  return new HackshError(
    "Standard output was closed by the downstream reader",
    { kind: "pipe", reason: "disconnected" },
    cause === undefined ? undefined : { cause },
  );
}

/** A writer without stream events: a write completes when `write` returns. */
function createWriterSink(stdout: OutputWriter, options: PipeSinkOptions): PipeSink {
  return {
    async write(line) {
      try {
        stdout.write(line);
      } catch (error) {
        throw writeError(error);
      }
      options.onWritten?.(line);
    },
    async close() {},
    disconnect: undefined,
  };
}

/**
 * A stream: waits for `'drain'` when `write` returns false, and treats EPIPE as a disconnected
 * downstream. The `'error'` listener stays at least until `close`, so a failed write never goes
 * unhandled.
 */
function createStreamSink(stream: EventOutput, options: PipeSinkOptions): PipeSink {
  const { signal } = options;
  let failure: HackshError | undefined;
  let disconnect: HackshError | undefined;
  let pending = 0;
  let needDrain = false;
  let waiting: (() => void) | undefined;
  const wake = (): void => {
    const resolve = waiting;
    waiting = undefined;
    resolve?.();
  };
  const fail = (error: HackshError): void => {
    if (failure === undefined) {
      failure = error;
      if (error.detail.kind === "pipe" && error.detail.reason === "disconnected") {
        disconnect = error;
        options.onDisconnect?.(error);
      }
    }
    wake();
  };
  const failWith = (error: unknown): void => {
    fail(isBrokenPipe(error) ? disconnected(error) : writeError(error));
  };
  const onError = (error: unknown): void => failWith(error);
  const listen = stream.on.bind(stream) as (event: string, listener: StreamListener) => unknown;
  const unlisten = stream.removeListener.bind(stream) as (
    event: string,
    listener: StreamListener,
  ) => unknown;
  listen("error", onError);

  const settle = async (ready: () => boolean): Promise<void> => {
    const onDrain = (): void => {
      needDrain = false;
      wake();
    };
    const onClose = (): void => fail(disconnected());
    const onAbort = (): void => wake();
    listen("drain", onDrain);
    listen("close", onClose);
    signal?.addEventListener("abort", onAbort);
    try {
      while (true) {
        if (failure) throw failure;
        if (ready()) return;
        if (signal?.aborted) throw signal.reason;
        await new Promise<void>((resolve) => {
          waiting = resolve;
        });
      }
    } finally {
      unlisten("drain", onDrain);
      unlisten("close", onClose);
      signal?.removeEventListener("abort", onAbort);
    }
  };

  return {
    async write(line) {
      if (failure) throw failure;
      let done = false;
      const complete = (error?: unknown): void => {
        if (done) return;
        done = true;
        pending -= 1;
        if (error) failWith(error);
        else {
          // A stream can accept a write and later report EPIPE through its callback.
          options.onWritten?.(line);
          wake();
        }
      };
      pending += 1;
      let accepted: unknown;
      try {
        accepted = stream.write(line, complete);
      } catch (error) {
        complete(error);
        throw failure!;
      }
      if (accepted === false) needDrain = true;
      await settle(() => !needDrain);
    },
    async close() {
      // After a failed or unfinished write, the listener stays: an `'error'` event can follow.
      await settle(() => pending === 0);
      unlisten("error", onError);
    },
    get disconnect() {
      return disconnect;
    },
  };
}

/**
 * Create the sink for a pipe command's stdout. A stream (with `on`, `once`, and `removeListener`)
 * gets backpressure and EPIPE handling; any other writer completes a write when `write` returns,
 * and only a synchronous throw counts as a failure.
 */
export function createPipeSink(stdout: OutputWriter, options: PipeSinkOptions = {}): PipeSink {
  return isEventOutput(stdout)
    ? createStreamSink(stdout, options)
    : createWriterSink(stdout, options);
}
