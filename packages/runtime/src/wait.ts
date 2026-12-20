import type { PrintEvent, PromptStatus, WaitEnd, WaitState } from "@hacksh/plain-printer";
import { terminalInUseMessage, type TerminalLock } from "./terminal.ts";

export interface WaitOptions {
  message: string;
  /**
   * How the wait ends on an animated terminal.
   * "done" (default) settles the message into one line: a completion line, or a failure line
   * when the work threw or the wait was aborted. "vanish" erases the line in every case.
   */
  end?: WaitEnd;
}

export type Wait = <T>(work: () => T | Promise<T>, options: WaitOptions) => Promise<T>;

export interface WaitContext {
  interactive: boolean;
  print(event: PrintEvent): Promise<void>;
  terminal: TerminalLock;
  signal: AbortSignal;
}

/** Create `ctx.wait`: show `options.message` while `work` runs and hold the terminal until it settles. */
export function createWait(context: WaitContext): Wait {
  const { interactive, terminal, signal } = context;
  return async function wait<T>(work: () => T | Promise<T>, options: WaitOptions): Promise<T> {
    const message: unknown = options?.message;
    if (typeof message !== "string" || message.length === 0) {
      throw new TypeError("Invalid wait: message must be a non-empty string");
    }
    if (typeof work !== "function") throw new TypeError("Wait work must be a function");
    signal.throwIfAborted();
    // A wait owns the terminal like a prompt: input readers and commands must not interleave.
    if (!terminal.acquire("prompt")) throw new Error(terminalInUseMessage(terminal.owner));

    let frame = 0;
    let stopped = false;
    let timer: NodeJS.Timeout | undefined;
    let rendering = Promise.resolve();
    let closing: Promise<void> | undefined;
    let failure: unknown;
    let failed = false;
    let succeeded = false;
    const end: WaitEnd | undefined = options.end;
    const print = (status: PromptStatus): Promise<void> =>
      context.print({
        type: "wait",
        wait: {
          message,
          status,
          ...(status === "closed" && end !== undefined ? { end } : {}),
          ...(status === "closed" && !succeeded ? { failed: true } : {}),
          ...(interactive ? { frame } : {}),
        } satisfies WaitState,
      });
    const recordFailure = (error: unknown): void => {
      if (failed) return;
      failed = true;
      failure = error;
    };
    const close = (): Promise<void> => {
      stopped = true;
      clearTimeout(timer);
      timer = undefined;
      closing ??= rendering.then(() => print("closed")).catch(recordFailure);
      return closing;
    };
    const tick = (): void => {
      timer = undefined;
      frame += 1;
      rendering = rendering
        .then(() => print("active"))
        .then(
          () => {
            if (!stopped) timer = setTimeout(tick, 80);
          },
          (error: unknown) => {
            recordFailure(error);
            void close();
          },
        );
    };
    const onAbort = (): void => {
      recordFailure(signal.reason);
      void close();
    };
    let outcome: { ok: true; value: T } | { ok: false; error: unknown };
    try {
      rendering = rendering.then(() => print("active")).catch(recordFailure);
      signal.addEventListener("abort", onAbort, { once: true });
      if (signal.aborted) onAbort();
      await rendering;
      if (failed) throw failure;
      if (interactive) timer = setTimeout(tick, 80);
      const value = await work();
      succeeded = !failed;
      outcome = { ok: true, value };
    } catch (error) {
      outcome = { ok: false, error };
    } finally {
      try {
        await close();
      } finally {
        signal.removeEventListener("abort", onAbort);
        terminal.release();
      }
    }
    // The callback remains awaited even after abort or a failed redraw, and its error wins.
    if (!outcome.ok) throw outcome.error;
    if (failed) throw failure;
    return outcome.value;
  };
}
