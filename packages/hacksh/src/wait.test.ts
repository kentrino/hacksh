import { getEventListeners } from "node:events";
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, describe, expect, expectTypeOf, it, vi } from "vite-plus/test";
import { createWait, PromptController, TerminalLock, type WaitOptions } from "@hacksh/runtime";
import { defineCommand } from "./command.ts";
import { HackshPromptError } from "./errors.ts";
import type { PrintEvent, Printer } from "./printer-api.ts";
import { runCommand } from "./run.ts";

function createHarness(
  options: { interactive?: boolean; print?: Printer["print"]; signal?: AbortSignal } = {},
) {
  const events: PrintEvent[] = [];
  const input = Object.assign(new PassThrough(), { isTTY: true, setRawMode: vi.fn() });
  const terminal = new TerminalLock();
  const signal = options.signal ?? new AbortController().signal;
  const print = async (event: PrintEvent): Promise<void> => {
    events.push(event);
    await options.print?.(event);
  };
  const interactive = options.interactive ?? true;
  const prompt = new PromptController({
    interactive,
    input,
    terminal,
    signal,
    print,
    createError: (message, errorOptions) => new HackshPromptError(message, errorOptions),
    isPromptError: (error) => error instanceof HackshPromptError,
  });
  const wait = createWait({ interactive, terminal, signal, print });
  return { prompt, wait, events, input, terminal, signal };
}

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

async function turn(): Promise<void> {
  const { promise, resolve } = deferred<void>();
  setImmediate(resolve);
  await promise;
}

describe("ctx.wait", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it.each(["sync", "async"] as const)(
    "returns the exact %s result without touching input and restores the terminal",
    async (mode) => {
      const { wait, events, input, terminal, signal } = createHarness();
      const resume = vi.spyOn(input, "resume");
      const pause = vi.spyOn(input, "pause");
      const value = { answer: 42 };
      const work = vi.fn(() => (mode === "sync" ? value : Promise.resolve(value)));
      const result = wait(work, { message: "Working" });
      expectTypeOf(result).toEqualTypeOf<Promise<{ answer: number }>>();
      await expect(result).resolves.toBe(value);
      expect(work).toHaveBeenCalledOnce();
      expect(events).toEqual([
        {
          type: "wait",
          wait: { message: "Working", status: "active", frame: 0 },
        },
        {
          type: "wait",
          wait: { message: "Working", status: "closed", frame: 0 },
        },
      ]);
      expect(input.setRawMode).not.toHaveBeenCalled();
      expect(resume).not.toHaveBeenCalled();
      expect(pause).not.toHaveBeenCalled();
      expect(input.listenerCount("data")).toBe(0);
      expect(input.listenerCount("keypress")).toBe(0);
      expect(getEventListeners(signal, "abort")).toHaveLength(0);
      expect(terminal.owner).toBeUndefined();
      expect(vi.getTimerCount()).toBe(0);
      await expect(wait(() => value, { message: "Loading" })).resolves.toBe(value);
      expect(events.at(-1)).toMatchObject({ wait: { message: "Loading", status: "closed" } });
    },
  );

  it.each([
    ["throw", new Error("callback failed")],
    ["reject", { failure: "callback" }],
    ["throw", undefined],
    ["reject", null],
  ] as const)("preserves a callback %s (%s) and permits reuse", async (mode, failure) => {
    const { wait, events, terminal, signal } = createHarness();
    await expect(
      wait(
        () => {
          if (mode === "throw") throw failure;
          return Promise.reject(failure);
        },
        { message: "Working" },
      ),
    ).rejects.toBe(failure);
    expect(events.at(-1)).toMatchObject({ wait: { status: "closed" } });
    expect(terminal.owner).toBeUndefined();
    expect(getEventListeners(signal, "abort")).toHaveLength(0);
    expect(vi.getTimerCount()).toBe(0);
    await expect(wait(() => "reused", { message: "Working again" })).resolves.toBe("reused");
  });

  it.each([undefined, {}, { message: "" }, { message: null }, { message: 42 }])(
    "rejects missing or invalid message options %j before starting work",
    async (options) => {
      const { wait, events, terminal } = createHarness();
      const work = vi.fn();
      await expect(wait(work, options as WaitOptions)).rejects.toThrow(TypeError);
      expect(work).not.toHaveBeenCalled();
      expect(events).toEqual([]);
      expect(terminal.owner).toBeUndefined();
    },
  );

  it("rejects a nonfunction callback before acquiring the terminal", async () => {
    const { wait, events, terminal } = createHarness();
    await expect(wait(null as unknown as () => void, { message: "Working" })).rejects.toThrow(
      new TypeError("Wait work must be a function"),
    );
    expect(events).toEqual([]);
    expect(terminal.owner).toBeUndefined();
  });

  it("rejects overlapping waits, input prompts, and terminal execution until work settles", async () => {
    const { wait, prompt, terminal } = createHarness();
    const work = deferred<string>();
    const result = wait(() => work.promise, { message: "Working" });
    const second = vi.fn();
    await expect(wait(second, { message: "Second wait" })).rejects.toThrow(
      new Error("Another prompt is already active"),
    );
    await expect(prompt.text({ message: "Input" })).rejects.toThrow(
      "Another prompt is already active",
    );
    expect(second).not.toHaveBeenCalled();
    expect(terminal.acquire("exec")).toBe(false);
    work.resolve("done");
    await expect(result).resolves.toBe("done");
    expect(terminal.acquire("exec")).toBe(true);
    await expect(wait(second, { message: "Second wait" })).rejects.toThrow(
      new Error("A command is using the terminal"),
    );
    expect(second).not.toHaveBeenCalled();
    expect(terminal.owner).toBe("exec");
    terminal.release();
  });

  it("rejects nested waits without losing the outer callback failure", async () => {
    const { wait, terminal, events } = createHarness();
    const inner = vi.fn();
    await expect(
      wait(() => wait(inner, { message: "Inner wait" }), { message: "Outer wait" }),
    ).rejects.toThrow(new Error("Another prompt is already active"));
    expect(inner).not.toHaveBeenCalled();
    expect(events).toHaveLength(2);
    expect(terminal.owner).toBeUndefined();
    await expect(wait(() => "reused", { message: "Working again" })).resolves.toBe("reused");
  });

  it("cannot start a wait while an input prompt owns the terminal", async () => {
    const { wait, prompt, input, terminal } = createHarness();
    const result = prompt.confirm({ message: "Continue?" });
    await turn();
    const work = vi.fn();
    await expect(wait(work, { message: "Working" })).rejects.toThrow(
      "Another prompt is already active",
    );
    expect(work).not.toHaveBeenCalled();
    expect(terminal.owner).toBe("prompt");
    input.write("y");
    await expect(result).resolves.toBe(true);
    await expect(wait(() => "reused", { message: "Working again" })).resolves.toBe("reused");
  });

  it("executes noninteractive work with static lifecycle events and no timer", async () => {
    const { wait, events, input, terminal } = createHarness({ interactive: false });
    const work = deferred<object>();
    const value = {};
    const result = wait(() => work.promise, { message: "Working" });
    await turn();
    expect(events).toEqual([{ type: "wait", wait: { message: "Working", status: "active" } }]);
    expect(terminal.owner).toBe("prompt");
    await expect(wait(() => undefined, { message: "Second wait" })).rejects.toThrow(
      "Another prompt is already active",
    );
    await vi.advanceTimersByTimeAsync(1_000);
    expect(events).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(0);
    work.resolve(value);
    await expect(result).resolves.toBe(value);
    expect(events.at(-1)).toEqual({
      type: "wait",
      wait: { message: "Working", status: "closed" },
    });
    expect(input.setRawMode).not.toHaveBeenCalled();
    expect(terminal.owner).toBeUndefined();
  });

  it("marks the closed state failed when the work throws, whatever end was asked for", async () => {
    for (const end of [undefined, "vanish"] as const) {
      const { wait, events } = createHarness();
      await expect(
        wait(
          () => {
            throw new Error("boom");
          },
          { message: "Working", end },
        ),
      ).rejects.toThrow("boom");
      const closed = events.at(-1);
      expect(closed).toMatchObject({ wait: { status: "closed", failed: true } });
      expect(closed?.type === "wait" ? closed.wait.end : undefined).toBe(end);
    }
  });

  it("marks the closed state failed when the invocation aborts during the wait", async () => {
    const controller = new AbortController();
    const { wait, events } = createHarness({ signal: controller.signal });
    const work = deferred<string>();
    const result = wait(() => work.promise, { message: "Working" });
    const settled = result.catch((error: unknown) => error);
    await turn();
    const cause = new Error("stop");
    controller.abort(cause);
    await turn();
    work.resolve("late");
    await expect(settled).resolves.toBe(cause);
    expect(events.at(-1)).toMatchObject({ wait: { status: "closed", failed: true } });
  });

  it("leaves a successful wait's closed state without end or failed by default", async () => {
    const { wait, events } = createHarness();
    await wait(() => "ok", { message: "Working" });
    const closed = events.at(-1);
    expect(closed).toEqual({
      type: "wait",
      wait: { message: "Working", status: "closed", frame: 0 },
    });
  });

  it("does not animate wait under CI even when streams are terminals", async () => {
    const input = Object.assign(new PassThrough(), { isTTY: true, setRawMode: vi.fn() });
    const output: string[] = [];
    const work = deferred<object>();
    const value = {};
    let returned: object | undefined;
    const result = runCommand(
      defineCommand({
        name: "wait-cli",
        async run({ wait }) {
          returned = await wait(() => work.promise, { message: "Working" });
        },
      }),
      [],
      {
        stdin: input,
        stdout: { isTTY: true, write: (text) => void output.push(text) },
        stderr: { isTTY: true, write: (text) => void output.push(text) },
        env: { CI: "1" },
      },
    );
    await turn();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(output).toEqual(["│  Working\n"]);
    expect(vi.getTimerCount()).toBe(0);
    work.resolve(value);
    await result;
    expect(returned).toBe(value);
    expect(output.join("")).not.toContain('{"type":');
    expect(input.setRawMode).not.toHaveBeenCalled();
  });

  it("advances frames only after the preceding print settles, without accumulating ticks", async () => {
    const blockedPrint = deferred<void>();
    let printing = 0;
    let maximumPrinting = 0;
    const { wait, events, terminal } = createHarness({
      print: async (event) => {
        printing += 1;
        maximumPrinting = Math.max(maximumPrinting, printing);
        if (event.type === "wait" && event.wait.frame === 1) {
          await blockedPrint.promise;
        }
        printing -= 1;
      },
    });
    const work = deferred<string>();
    const result = wait(() => work.promise, { message: "Working" });
    await turn();
    await vi.advanceTimersByTimeAsync(80);
    expect(events).toHaveLength(2);
    expect(events[1]).toMatchObject({ wait: { status: "active", frame: 1 } });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(events).toHaveLength(2);
    expect(vi.getTimerCount()).toBe(0);
    work.resolve("done");
    await turn();
    expect(events).toHaveLength(2);
    expect(terminal.owner).toBe("prompt");
    blockedPrint.resolve();
    await expect(result).resolves.toBe("done");
    expect(maximumPrinting).toBe(1);
    expect(events.at(-1)).toMatchObject({ wait: { status: "closed", frame: 1 } });
    expect(vi.getTimerCount()).toBe(0);
    expect(terminal.owner).toBeUndefined();
  });

  it("continues animating while work is pending and stops after completion", async () => {
    const { wait, events } = createHarness();
    const work = deferred<string>();
    const result = wait(() => work.promise, { message: "Working" });
    await turn();
    await vi.advanceTimersByTimeAsync(240);
    expect(events.map((event) => event.type === "wait" && event.wait)).toEqual([
      { message: "Working", status: "active", frame: 0 },
      { message: "Working", status: "active", frame: 1 },
      { message: "Working", status: "active", frame: 2 },
      { message: "Working", status: "active", frame: 3 },
    ]);
    work.resolve("done");
    await result;
    await vi.advanceTimersByTimeAsync(1_000);
    expect(events).toHaveLength(5);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("closes after an initial printer failure, skips work, and releases the lock", async () => {
    const cause = new Error("initial print failed");
    let failed = false;
    const { wait, events, terminal, signal } = createHarness({
      print: () => {
        if (!failed) {
          failed = true;
          throw cause;
        }
      },
    });
    const work = vi.fn();
    await expect(wait(work, { message: "Working" })).rejects.toBe(cause);
    expect(work).not.toHaveBeenCalled();
    expect(events.map((event) => event.type === "wait" && event.wait.status)).toEqual([
      "active",
      "closed",
    ]);
    expect(terminal.owner).toBeUndefined();
    expect(getEventListeners(signal, "abort")).toHaveLength(0);
    expect(vi.getTimerCount()).toBe(0);
    await expect(wait(() => "reused", { message: "Working again" })).resolves.toBe("reused");
  });

  it.each(["resolve", "reject"] as const)(
    "closes promptly after a tick failure but awaits callback %s before releasing its lock",
    async (outcome) => {
      const cause = new Error("tick print failed");
      const callbackFailure = new Error("callback failed");
      const { wait, events, terminal, signal } = createHarness({
        print: (event) => {
          if (event.type === "wait" && event.wait.frame === 1) {
            throw cause;
          }
        },
      });
      const work = deferred<string>();
      const result = wait(() => work.promise, { message: "Working" });
      let settled = false;
      void result.then(
        () => {
          settled = true;
        },
        () => {
          settled = true;
        },
      );
      await turn();
      await vi.advanceTimersByTimeAsync(80);
      expect(events.map((event) => event.type === "wait" && event.wait.status)).toEqual([
        "active",
        "active",
        "closed",
      ]);
      await vi.advanceTimersByTimeAsync(10_000);
      expect(events).toHaveLength(3);
      expect(vi.getTimerCount()).toBe(0);
      expect(settled).toBe(false);
      expect(terminal.owner).toBe("prompt");
      await expect(wait(() => undefined, { message: "Second wait" })).rejects.toThrow(
        "Another prompt is already active",
      );
      if (outcome === "resolve") {
        work.resolve("done");
        await expect(result).rejects.toBe(cause);
      } else {
        work.reject(callbackFailure);
        await expect(result).rejects.toBe(callbackFailure);
      }
      expect(terminal.owner).toBeUndefined();
      expect(getEventListeners(signal, "abort")).toHaveLength(0);
      await expect(wait(() => "reused", { message: "Working again" })).resolves.toBe("reused");
    },
  );

  it.each(["resolve", "reject"] as const)(
    "handles a closing printer failure after callback %s without losing the callback error",
    async (outcome) => {
      const cause = new Error("close failed");
      const callbackFailure = new Error("callback failed");
      const { wait, terminal, signal, events } = createHarness({
        print: (event) => {
          if (event.type === "wait" && event.wait.status === "closed") throw cause;
        },
      });
      const result = wait(
        () => {
          if (outcome === "reject") throw callbackFailure;
          return "done";
        },
        { message: "Working" },
      );
      if (outcome === "reject") await expect(result).rejects.toBe(callbackFailure);
      else await expect(result).rejects.toBe(cause);
      expect(events).toHaveLength(2);
      expect(terminal.owner).toBeUndefined();
      expect(terminal.acquire("exec")).toBe(true);
      terminal.release();
      expect(getEventListeners(signal, "abort")).toHaveLength(0);
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  it("rejects a pre-aborted invocation without starting work or touching the terminal", async () => {
    const controller = new AbortController();
    const cause = new Error("aborted");
    controller.abort(cause);
    const { wait, events, terminal, signal, input } = createHarness({ signal: controller.signal });
    const work = vi.fn();
    await expect(wait(work, { message: "Working" })).rejects.toBe(cause);
    expect(work).not.toHaveBeenCalled();
    expect(events).toEqual([]);
    expect(input.setRawMode).not.toHaveBeenCalled();
    expect(terminal.owner).toBeUndefined();
    expect(getEventListeners(signal, "abort")).toHaveLength(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([
    [true, "resolve"],
    [true, "reject"],
    [false, "resolve"],
  ] as const)(
    "closes on abort but awaits callback %s/%s before releasing the terminal",
    async (interactive, outcome) => {
      const controller = new AbortController();
      const cause = new Error("aborted");
      const callbackFailure = new Error("callback aborted");
      const { wait, events, terminal, signal } = createHarness({
        interactive,
        signal: controller.signal,
      });
      const work = deferred<string>();
      const started = vi.fn(() => work.promise);
      const result = wait(started, { message: "Working" });
      let settled = false;
      void result.then(
        () => {
          settled = true;
        },
        () => {
          settled = true;
        },
      );
      await turn();
      expect(started).toHaveBeenCalledOnce();
      controller.abort(cause);
      await turn();
      expect(events.at(-1)).toMatchObject({ wait: { status: "closed" } });
      expect(settled).toBe(false);
      expect(terminal.owner).toBe("prompt");
      expect(getEventListeners(signal, "abort")).toHaveLength(0);
      expect(vi.getTimerCount()).toBe(0);
      await vi.advanceTimersByTimeAsync(1_000);
      expect(events).toHaveLength(2);
      if (outcome === "resolve") {
        work.resolve("done");
        await expect(result).rejects.toBe(cause);
      } else {
        work.reject(callbackFailure);
        await expect(result).rejects.toBe(callbackFailure);
      }
      expect(events).toHaveLength(2);
      expect(terminal.owner).toBeUndefined();
      expect(terminal.acquire("exec")).toBe(true);
      terminal.release();
    },
  );

  it("serializes closing after abort during the initial render and does not start work", async () => {
    const controller = new AbortController();
    const cause = new Error("aborted");
    const blockedPrint = deferred<void>();
    const { wait, events, terminal, signal } = createHarness({
      signal: controller.signal,
      print: async (event) => {
        if (event.type === "wait" && event.wait.status === "active") {
          controller.abort(cause);
          await blockedPrint.promise;
        }
      },
    });
    const work = vi.fn();
    const result = wait(work, { message: "Working" });
    await turn();
    expect(events).toHaveLength(1);
    expect(terminal.owner).toBe("prompt");
    expect(vi.getTimerCount()).toBe(0);
    blockedPrint.resolve();
    await expect(result).rejects.toBe(cause);
    expect(work).not.toHaveBeenCalled();
    expect(events.at(-1)).toMatchObject({ wait: { status: "closed" } });
    expect(terminal.owner).toBeUndefined();
    expect(getEventListeners(signal, "abort")).toHaveLength(0);
  });
});
