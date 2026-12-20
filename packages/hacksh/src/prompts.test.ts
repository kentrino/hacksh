import { getEventListeners } from "node:events";
import { PassThrough } from "node:stream";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { describe, expect, expectTypeOf, it } from "vite-plus/test";
import { createPrintQueue } from "@hacksh/plain-printer";
import { PromptController, TerminalLock } from "@hacksh/runtime";
import { HackshError, summarizeError } from "./errors.ts";
import type { PrintEvent } from "./printer-api.ts";
import { defineCommand } from "./command.ts";
import { runCommand } from "./run.ts";

/** Run with `onError` and reject with the reported `HackshError`, so assertions can read it. */
async function reported(
  invoke: (onError: (error: HackshError) => void) => Promise<number>,
): Promise<number> {
  let reportedError: HackshError | undefined;
  const exitCode = await invoke((error) => {
    reportedError = error;
  });
  if (reportedError !== undefined) throw reportedError;
  return exitCode;
}

class TestInput extends PassThrough {
  readonly isTTY = true;
  isRaw = false;
  readonly rawModes: boolean[] = [];

  setRawMode(mode: boolean): this {
    this.isRaw = mode;
    this.rawModes.push(mode);
    return this;
  }
}

const terminalOutput = { isTTY: true, write: () => undefined };

async function turn(): Promise<void> {
  await new Promise<void>((resolve) => setImmediate(resolve));
}

describe("interactive prompts", () => {
  it("selects typed values and renders selection states through the invocation printer", async () => {
    const input = new TestInput();
    const events: PrintEvent[] = [];
    const command = defineCommand({
      name: "command",
      async run({ prompt }) {
        const value = await prompt.select({
          message: "Environment",
          options: [
            { value: "staging", hint: "safe" },
            { value: "production", label: "Production" },
          ] as const,
          initialValue: "staging",
        });
        expectTypeOf(value).toEqualTypeOf<"staging" | "production">();
        expect(value).toBe("production");
      },
    });

    const result = runCommand(command, [], {
      stdin: input,
      stderr: terminalOutput,
      printer: { print: (event) => void events.push(event) },
      env: {},
    });
    await turn();
    input.write("\u001b[B\r");

    await result;
    const prompts = events.filter((event) => event.type === "prompt");
    expect(prompts.map(({ prompt }) => prompt.status)).toEqual(["active", "active", "submitted"]);
    expect(prompts[1]).toMatchObject({
      prompt: { choices: [{ selected: false }, { selected: true }] },
    });
    expect(input.rawModes).toEqual([true, false]);
    expect(input.isRaw).toBe(false);
    expect(input.listenerCount("keypress")).toBe(0);
  });

  it("confirms, edits text, displays placeholders, and retries validation", async () => {
    const input = new TestInput();
    const events: PrintEvent[] = [];
    const command = defineCommand({
      name: "command",
      async run({ prompt }) {
        const confirmed = await prompt.confirm({ message: "Continue?", initialValue: true });
        const text = await prompt.text({
          message: "Name",
          placeholder: "three letters",
          validate: (value) => (value.length < 3 ? "Too short" : undefined),
        });
        expect({ confirmed, text }).toEqual({ confirmed: true, text: "xhi" });
      },
    });

    const result = runCommand(command, [], {
      stdin: input,
      stderr: terminalOutput,
      printer: { print: (event) => void events.push(event) },
      env: {},
    });
    await turn();
    input.write("\r");
    await turn();
    input.write("x\rhi\r");

    await result;
    expect(events).toContainEqual({
      type: "prompt",
      prompt: expect.objectContaining({
        kind: "text",
        status: "active",
        placeholder: "three letters",
      }),
    });
    expect(events).toContainEqual({
      type: "prompt",
      prompt: expect.objectContaining({ kind: "text", status: "error", error: "Too short" }),
    });
    expect(input.rawModes).toEqual([true, false, true, false]);
    expect(input.listenerCount("keypress")).toBe(0);
  });

  it("switches confirm selection with arrow keys and Tab before submitting on Enter", async () => {
    const input = new TestInput();
    const events: PrintEvent[] = [];
    const command = defineCommand({
      name: "command",
      async run({ prompt }) {
        const first = await prompt.confirm({ message: "Deploy?" });
        const second = await prompt.confirm({ message: "Migrate?", initialValue: true });
        expect({ first, second }).toEqual({ first: true, second: false });
      },
    });

    const result = runCommand(command, [], {
      stdin: input,
      stderr: terminalOutput,
      printer: { print: (event) => void events.push(event) },
      env: {},
    });
    await turn();
    input.write("\u001b[C\u001b[D\t\r");
    await turn();
    input.write("\u001b[D\r");

    await result;
    const confirmStates = events.flatMap((event) =>
      event.type === "prompt" && event.prompt.kind === "confirm"
        ? [
            {
              message: event.prompt.message,
              status: event.prompt.status,
              value: event.prompt.value,
            },
          ]
        : [],
    );
    expect(confirmStates).toEqual([
      { message: "Deploy?", status: "active", value: false },
      { message: "Deploy?", status: "active", value: true },
      { message: "Deploy?", status: "active", value: false },
      { message: "Deploy?", status: "active", value: true },
      { message: "Deploy?", status: "submitted", value: true },
      { message: "Migrate?", status: "active", value: true },
      { message: "Migrate?", status: "active", value: false },
      { message: "Migrate?", status: "submitted", value: false },
    ]);
  });

  it("accepts f/F, ignores function keys, and removes a full Unicode code point", async () => {
    const input = new TestInput();
    const command = defineCommand({
      name: "command",
      async run({ prompt }) {
        const letters = await prompt.text({ message: "Letters" });
        const unicode = await prompt.text({ message: "Unicode" });
        expect({ letters, unicode }).toEqual({ letters: "fF", unicode: "A" });
      },
    });
    const result = runCommand(command, [], {
      stdin: input,
      stderr: terminalOutput,
      printer: { print: () => undefined },
      env: {},
    });
    await turn();
    input.write("fF\u001bOP\rA😀\u007f\r");

    await result;
  });

  it("preserves pasted type-ahead for the next prompt", async () => {
    const input = new TestInput();
    const command = defineCommand({
      name: "command",
      async run({ prompt }) {
        const confirmed = await prompt.confirm({ message: "Continue?" });
        const name = await prompt.text({ message: "Name" });
        expect({ confirmed, name }).toEqual({ confirmed: true, name: "name" });
      },
    });
    const result = runCommand(command, [], {
      stdin: input,
      stderr: terminalOutput,
      printer: { print: () => undefined },
      env: {},
    });
    await turn();
    input.write("yname\r");

    await result;
  });

  it("treats an empty validation message as valid", async () => {
    const input = new TestInput();
    const result = runCommand(
      defineCommand({
        name: "command",
        run: async ({ prompt }) => {
          const value = await prompt.text({ message: "Value", validate: () => "" });
          expect(value).toBe("accepted");
        },
      }),
      [],
      {
        stdin: input,
        stderr: terminalOutput,
        printer: { print: () => undefined },
        env: {},
      },
    );
    await turn();
    input.write("accepted\r");

    await result;
  });

  it("always rejects noninteractive prompts, including prompts with defaults", async () => {
    const input = new TestInput();
    const command = defineCommand({
      name: "command",
      async run({ prompt }) {
        await prompt.confirm({ message: "Continue?", initialValue: true });
      },
    });

    const result = reported((onError) =>
      runCommand(command, [], {
        stdin: input,
        stderr: terminalOutput,
        env: { CI: "1" },
        onError,
      }),
    );
    await expect(result).rejects.toMatchObject({
      name: "HackshError",
      detail: {
        kind: "prompt",
        reason: "non-interactive",
        nonInteractiveReason: "ci",
        prompt: { kind: "confirm", message: "Continue?" },
      },
    });
    expect(input.rawModes).toEqual([]);
  });

  it.each([
    ["CI", { CI: "1" }, true, true, "ci", "because CI is set"],
    ["piped stdin", {}, false, true, "stdin-not-tty", "because standard input is not a terminal"],
    [
      "redirected stderr",
      {},
      true,
      false,
      "stderr-not-tty",
      "because standard error is not a terminal",
    ],
  ] as const)(
    "names the cause when %s makes a prompt non-interactive",
    async (_name, env, stdinIsTTY, stderrIsTTY, nonInteractiveReason, cause) => {
      const input = Object.assign(new TestInput(), { isTTY: stdinIsTTY });
      const command = defineCommand({
        name: "command",
        async run({ prompt }) {
          await prompt.text({ message: "Name" });
        },
      });
      const error = await reported((onError) =>
        runCommand(command, [], {
          stdin: input,
          stdout: { isTTY: false, write: () => undefined },
          stderr: { isTTY: stderrIsTTY, write: () => undefined },
          env,
          onError,
        }),
      ).catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(HackshError);
      expect(error).toMatchObject({
        detail: { kind: "prompt", reason: "non-interactive", nonInteractiveReason },
      });
      expect((error as Error).message).toBe(`Cannot request text input ${cause}: Name`);
      expect(summarizeError(error)).toMatchObject({ kind: "prompt", nonInteractiveReason });
    },
  );

  it("prompts when stdout is piped but stdin and stderr are terminals", async () => {
    const input = new TestInput();
    const stdout: string[] = [];
    const stderr: string[] = [];
    const command = defineCommand({
      name: "command",
      async run({ prompt, output }) {
        const name = await prompt.text({ message: "Name" });
        output.println(name);
      },
    });
    const result = runCommand(command, [], {
      stdin: input,
      stdout: { isTTY: false, write: (text) => void stdout.push(text) },
      stderr: { isTTY: true, write: (text) => void stderr.push(text) },
      env: { NO_COLOR: "1" },
    });
    await turn();
    input.write("fox\r");
    await expect(result).resolves.toBe(0);
    expect(stdout).toEqual(["fox\n"]);
    expect(stderr.join("")).toContain("Name: fox");
  });

  it("distinguishes cancellation and EOF and restores input state", async () => {
    for (const [sequence, reason] of [
      ["\u0003", "cancelled"],
      ["\u0004", "eof"],
    ] as const) {
      const input = new TestInput();
      const events: PrintEvent[] = [];
      const command = defineCommand({
        name: "command",
        run: async ({ prompt }) => {
          await prompt.text({ message: "Value" });
        },
      });
      const result = reported((onError) =>
        runCommand(command, [], {
          stdin: input,
          stderr: terminalOutput,
          printer: { print: (event) => void events.push(event) },
          env: {},
          onError,
        }),
      );
      await turn();
      input.write(sequence);
      await expect(result).rejects.toMatchObject({ detail: { kind: "prompt", reason } });
      expect(input.isRaw).toBe(false);
      expect(input.listenerCount("keypress")).toBe(0);
      expect(events.at(-1)).toMatchObject({ type: "prompt", prompt: { status: "closed" } });
    }
  });

  it("fails a waiting prompt as aborted when the invocation signal aborts", async () => {
    const input = new TestInput();
    const events: PrintEvent[] = [];
    const controller = new AbortController();
    const reason = new Error("stop");
    const result = reported((onError) =>
      runCommand(
        defineCommand({
          name: "command",
          run: async ({ prompt }) => {
            await prompt.text({ message: "Value" });
          },
        }),
        [],
        {
          stdin: input,
          stderr: terminalOutput,
          printer: { print: (event) => void events.push(event) },
          env: {},
          signal: controller.signal,
          onError,
        },
      ),
    );
    await turn();
    controller.abort(reason);

    await expect(result).rejects.toMatchObject({
      name: "HackshError",
      detail: { kind: "prompt", reason: "aborted" },
      cause: reason,
    });
    expect(input.rawModes).toEqual([true, false]);
    expect(input.listenerCount("data")).toBe(0);
    expect(getEventListeners(controller.signal, "abort")).toHaveLength(0);
    expect(events.at(-1)).toMatchObject({ type: "prompt", prompt: { status: "closed" } });
  });

  it("fails a prompt started after the invocation signal aborted without touching the terminal", async () => {
    const input = new TestInput();
    const events: PrintEvent[] = [];
    const controller = new AbortController();
    const reason = new Error("stop");
    const result = reported((onError) =>
      runCommand(
        defineCommand({
          name: "command",
          run: async ({ prompt }) => {
            controller.abort(reason);
            await prompt.confirm({ message: "Continue?" });
          },
        }),
        [],
        {
          stdin: input,
          stderr: terminalOutput,
          printer: { print: (event) => void events.push(event) },
          env: {},
          signal: controller.signal,
          onError,
        },
      ),
    );

    await expect(result).rejects.toMatchObject({
      detail: { kind: "prompt", reason: "aborted" },
      cause: reason,
    });
    expect(input.rawModes).toEqual([]);
    expect(events).toEqual([]);
  });

  it("closes a cancelled prompt before caught-error logs", async () => {
    const input = new TestInput();
    const events: PrintEvent[] = [];
    const command = defineCommand({
      name: "command",
      async run({ logger, prompt }) {
        await prompt.text({ message: "Cancel me" }).catch((error: unknown) => {
          expect(error).toMatchObject({ detail: { kind: "prompt", reason: "cancelled" } });
        });
        logger.info("first log");
        logger.info("second log");
        return;
      },
    });
    const result = runCommand(command, [], {
      stdin: input,
      stderr: terminalOutput,
      printer: { print: (event) => void events.push(event) },
      env: {},
    });
    await turn();
    input.write("\u0003");
    await result;

    expect(events.map((event) => event.type)).toEqual(["prompt", "prompt", "log", "log"]);
    expect(events[1]).toMatchObject({ type: "prompt", prompt: { status: "closed" } });
  });

  it("rejects overlapping prompts on the invocation prompter", async () => {
    const input = new TestInput();
    const queue = createPrintQueue({ print: () => undefined });
    const prompt = new PromptController({
      interactive: true,
      input,
      print: (event) => queue.printChecked(event),
      terminal: new TerminalLock(),
      signal: new AbortController().signal,
    });
    const first = prompt.text({ message: "First" });
    await expect(prompt.confirm({ message: "Second" })).rejects.toMatchObject({
      detail: {
        kind: "prompt",
        reason: "overlapping",
        prompt: { kind: "confirm", message: "Second" },
      },
    });
    input.write("ok\r");
    await expect(first).resolves.toBe("ok");
    await queue.drain();
  });

  it("defines invalid options, input errors, and printer errors", async () => {
    const input = new TestInput();
    const states: string[] = [];
    const prompt = new PromptController({
      interactive: true,
      input,
      print: async (event) => {
        if (event.type === "prompt") states.push(event.prompt.status);
      },
      terminal: new TerminalLock(),
      signal: new AbortController().signal,
    });
    await expect(prompt.select({ message: "Empty", options: [] })).rejects.toMatchObject({
      detail: { kind: "prompt", reason: "invalid-options" },
    });
    await expect(
      prompt.select({
        message: "Duplicate",
        options: [{ value: "same" }, { value: "same" }],
      }),
    ).rejects.toMatchObject({ detail: { kind: "prompt", reason: "invalid-options" } });

    const brokenPrinter = new PromptController({
      interactive: true,
      input,
      print: async () => Promise.reject(new Error("write failed")),
      terminal: new TerminalLock(),
      signal: new AbortController().signal,
    });
    await expect(brokenPrinter.text({ message: "Value" })).rejects.toMatchObject({
      detail: { kind: "prompt", reason: "printer-error" },
      cause: expect.objectContaining({ message: "write failed" }),
    });
    expect(input.rawModes).toEqual([true, false]);

    const inputFailure = prompt.text({ message: "Value" });
    await turn();
    input.emit("error", new Error("read failed"));
    await expect(inputFailure).rejects.toMatchObject({
      detail: { kind: "prompt", reason: "input-error" },
      cause: expect.objectContaining({ message: "read failed" }),
    });
    expect(input.isRaw).toBe(false);
    expect(states).toEqual(["active", "closed"]);
  });

  it("rejects a stdin value without readable-stream operations", async () => {
    const prompt = new PromptController({
      interactive: true,
      input: { isTTY: true } as TestInput,
      print: async () => undefined,
      terminal: new TerminalLock(),
      signal: new AbortController().signal,
    });
    await expect(prompt.text({ message: "Value" })).rejects.toMatchObject({
      detail: { kind: "prompt", reason: "input-error" },
      message: "Interactive input is not a readable stream",
    });
  });

  it("propagates a submitted-state printer failure after cleaning up", async () => {
    const input = new TestInput();
    let calls = 0;
    const prompt = new PromptController({
      interactive: true,
      input,
      print: async () => {
        calls += 1;
        if (calls === 2) throw new Error("final write failed");
      },
      terminal: new TerminalLock(),
      signal: new AbortController().signal,
    });
    const result = prompt.confirm({ message: "Continue?" });
    await turn();
    input.write("y");
    await expect(result).rejects.toMatchObject({
      detail: { kind: "prompt", reason: "printer-error" },
    });
    expect(input.isRaw).toBe(false);
    expect(input.listenerCount("keypress")).toBe(0);
  });

  it("preserves a structured printer error through runCommand draining", async () => {
    const input = new TestInput();
    const failure = new Error("printer failed");
    const result = reported((onError) =>
      runCommand(
        defineCommand({
          name: "command",
          run: async ({ prompt }) => {
            await prompt.text({ message: "Value" });
          },
        }),
        [],
        {
          stdin: input,
          stderr: terminalOutput,
          env: {},
          printer: { print: async () => Promise.reject(failure) },
          onError,
        },
      ),
    );
    await expect(result).rejects.toMatchObject({
      detail: { kind: "prompt", reason: "printer-error" },
      cause: failure,
    });
    expect(input.isRaw).toBe(false);
  });

  it("attempts a closing render after a printer failure and preserves the first error", async () => {
    const input = new TestInput();
    const states: string[] = [];
    const failure = new Error("redraw failed");
    const prompt = new PromptController({
      interactive: true,
      input,
      print: async (event) => {
        if (event.type !== "prompt") return;
        states.push(event.prompt.status);
        if (states.length === 2) throw failure;
      },
      terminal: new TerminalLock(),
      signal: new AbortController().signal,
    });
    const result = prompt.text({ message: "Value" });
    await turn();
    input.write("a");

    await expect(result).rejects.toMatchObject({
      detail: { kind: "prompt", reason: "printer-error" },
      cause: failure,
    });
    expect(states).toEqual(["active", "active", "closed"]);
    expect(input.isRaw).toBe(false);
  });
});

describe("autocomplete prompts", () => {
  it("filters labels case-insensitively in definition order and infers literal values", async () => {
    const input = new TestInput();
    const events: PrintEvent[] = [];
    const result = runCommand(
      defineCommand({
        name: "command",
        async run({ prompt }) {
          const value = await prompt.autocomplete({
            message: "Language",
            placeholder: "Search languages",
            options: [
              { value: "ts", label: "TypeScript", hint: "typed" },
              { value: "js", label: "JavaScript" },
              { value: "script" },
              { value: "script-value", label: "Other" },
            ],
          });
          expectTypeOf(value).toEqualTypeOf<"ts" | "js" | "script" | "script-value">();
          expect(value).toBe("js");
        },
      }),
      [],
      {
        stdin: input,
        stderr: terminalOutput,
        printer: { print: (event) => void events.push(event) },
        env: {},
      },
    );
    await turn();
    input.write("ScRiPt\u001b[B\u001b[B\r");
    await result;
    const states = events.flatMap((event) =>
      event.type === "prompt" && event.prompt.kind === "autocomplete" ? [event.prompt] : [],
    );
    expect(states[0]).toMatchObject({
      query: "",
      phase: "input",
      placeholder: "Search languages",
      choices: [
        { value: "ts", selected: false, hint: "typed" },
        { value: "js", selected: false },
        { value: "script", selected: false },
        { value: "script-value", selected: false },
      ],
    });
    expect(states[0]).not.toHaveProperty("value");
    expect(states.find((state) => state.query === "ScRiPt")).toMatchObject({
      phase: "input",
      choices: [{ value: "ts" }, { value: "js" }, { value: "script" }],
    });
    expect(states.at(-1)).toMatchObject({
      status: "submitted",
      phase: "select",
      value: "js",
      query: "ScRiPt",
    });
    expect(input.rawModes).toEqual([true, false]);
    expect(input.listenerCount("data")).toBe(0);
  });
});

describe.each(["select", "autocomplete"] as const)("%s sorting", (kind) => {
  it("sorts numeric keys stably without mutating readonly options", async () => {
    const input = new TestInput();
    const events: PrintEvent[] = [];
    const options = Object.freeze([
      Object.freeze({ value: "last", priority: 10 }),
      Object.freeze({ value: "first-tie", priority: 2 }),
      Object.freeze({ value: "second-tie", priority: 2 }),
      Object.freeze({ value: "first", priority: -1 }),
    ]);
    const calls: (typeof options)[number][] = [];
    const prompt = new PromptController({
      interactive: true,
      input,
      print: async (event) => void events.push(event),
      terminal: new TerminalLock(),
      signal: new AbortController().signal,
    });
    const result = prompt[kind]({
      message: "Priority",
      options,
      sortBy: (item) => {
        calls.push(item);
        return item.priority;
      },
    });
    await turn();
    expect(events[0]).toMatchObject({
      prompt: {
        choices: [
          { value: "first" },
          { value: "first-tie" },
          { value: "second-tie" },
          { value: "last" },
        ],
      },
    });
    input.write(kind === "select" ? "\u001b[B\u001b[B\r" : "\u001b[B\u001b[B\u001b[B\r");
    await expect(result).resolves.toBe("second-tie");
    expect(calls).toHaveLength(options.length);
    for (const item of options) {
      expect(calls.filter((called) => called === item)).toHaveLength(1);
    }
    expect(options.map((item) => item.value)).toEqual(["last", "first-tie", "second-tie", "first"]);
  });

  it("orders string keys lexically rather than numerically or by locale", async () => {
    const input = new TestInput();
    const events: PrintEvent[] = [];
    const prompt = new PromptController({
      interactive: true,
      input,
      print: async (event) => void events.push(event),
      terminal: new TerminalLock(),
      signal: new AbortController().signal,
    });
    const result = prompt[kind]({
      message: "Lexical",
      options: [
        { value: "ä" },
        { value: "a" },
        { value: "Z" },
        { value: "2" },
        { value: "10" },
        { value: "empty-key" },
      ],
      sortBy: (item) => (item.value === "empty-key" ? "" : item.value),
    });
    await turn();
    expect(events[0]).toMatchObject({
      prompt: {
        choices: [
          { value: "empty-key" },
          { value: "10" },
          { value: "2" },
          { value: "Z" },
          { value: "a" },
          { value: "ä" },
        ],
      },
    });
    input.write(kind === "select" ? "\r" : "\u001b[B\r");
    await expect(result).resolves.toBe("empty-key");
  });

  it.each([
    ["undefined key", () => undefined],
    ["null key", () => null],
    ["boolean key", () => true],
    ["object key", () => ({})],
    ["bigint key", () => 1n],
    ["symbol key", () => Symbol("key")],
    ["NaN key", () => Number.NaN],
    ["mixed key types", (item: { value: string }) => (item.value === "one" ? 1 : "2")],
    ["nonfunction callback", "value"],
    ["null callback", null],
  ])("rejects %s without acquiring input", async (_name, sortBy) => {
    const input = new TestInput();
    const events: PrintEvent[] = [];
    const terminal = new TerminalLock();
    const signal = new AbortController().signal;
    const prompt = new PromptController({
      interactive: true,
      input,
      print: async (event) => void events.push(event),
      terminal,
      signal,
    });
    const options = {
      message: "Invalid sorting",
      options: [{ value: "one" }, { value: "two" }],
      sortBy,
    } as unknown as Parameters<typeof prompt.select>[0];
    await expect(prompt[kind](options)).rejects.toMatchObject({
      name: "HackshError",
      detail: {
        kind: "prompt",
        reason: "invalid-options",
        prompt: { kind, message: "Invalid sorting" },
      },
    });
    expect(events).toEqual([]);
    expect(input.rawModes).toEqual([]);
    expect(input.listenerCount("data")).toBe(0);
    expect(input.listenerCount("keypress")).toBe(0);
    expect(getEventListeners(signal, "abort")).toHaveLength(0);
    expect(terminal.owner).toBeUndefined();
  });

  it("preserves a callback failure and leaves the controller usable", async () => {
    const input = new TestInput();
    const events: PrintEvent[] = [];
    const terminal = new TerminalLock();
    const signal = new AbortController().signal;
    const cause = new Error("Cannot rank item");
    const prompt = new PromptController({
      interactive: true,
      input,
      print: async (event) => void events.push(event),
      terminal,
      signal,
    });
    await expect(
      prompt[kind]({
        message: "Broken sorting",
        options: [{ value: "one" }, { value: "two" }],
        sortBy: (item) => {
          if (item.value === "two") throw cause;
          return 1;
        },
      }),
    ).rejects.toMatchObject({
      name: "HackshError",
      detail: {
        kind: "prompt",
        reason: "input-error",
        prompt: { kind, message: "Broken sorting" },
      },
      cause,
    });
    expect(events).toEqual([]);
    expect(input.rawModes).toEqual([]);
    expect(input.listenerCount("data")).toBe(0);
    expect(input.listenerCount("keypress")).toBe(0);
    expect(getEventListeners(signal, "abort")).toHaveLength(0);
    expect(terminal.owner).toBeUndefined();
    const recovery = prompt[kind]({ message: "Recovery", options: [{ value: "ok" }] });
    await turn();
    input.write(kind === "select" ? "\r" : "\u001b[B\r");
    await expect(recovery).resolves.toBe("ok");
    expect(input.rawModes).toEqual([true, false]);
    expect(terminal.owner).toBeUndefined();
  });
});

it("locates select initialValue in sorted order before navigating", async () => {
  const input = new TestInput();
  const events: PrintEvent[] = [];
  const prompt = new PromptController({
    interactive: true,
    input,
    print: async (event) => void events.push(event),
    terminal: new TerminalLock(),
    signal: new AbortController().signal,
  });
  const result = prompt.select({
    message: "Priority",
    options: [
      { value: "middle", priority: 2 },
      { value: "last", priority: 3 },
      { value: "first", priority: 1 },
    ],
    initialValue: "middle",
    sortBy: (item) => item.priority,
  });
  await turn();
  expect(events[0]).toMatchObject({
    prompt: {
      value: "middle",
      choices: [
        { value: "first", selected: false },
        { value: "middle", selected: true },
        { value: "last", selected: false },
      ],
    },
  });
  input.write("\u001b[A\r");
  await expect(result).resolves.toBe("first");
});

it("filters sorted autocomplete choices without reevaluating keys as the query changes", async () => {
  const input = new TestInput();
  const events: PrintEvent[] = [];
  const calls: string[] = [];
  const prompt = new PromptController({
    interactive: true,
    input,
    print: async (event) => void events.push(event),
    terminal: new TerminalLock(),
    signal: new AbortController().signal,
  });
  const result = prompt.autocomplete({
    message: "Priority",
    options: [
      { value: "late", label: "Match late", priority: 10 },
      { value: "other", label: "Other", priority: 0 },
      { value: "early", label: "Match early", priority: 2 },
    ],
    sortBy: (item) => {
      calls.push(item.value);
      return item.priority;
    },
  });
  await turn();
  expect(events[0]).toMatchObject({
    prompt: { choices: [{ value: "other" }, { value: "early" }, { value: "late" }] },
  });
  input.write("mat\u001b[B");
  await turn();
  expect(events.at(-1)).toMatchObject({
    prompt: {
      phase: "select",
      query: "mat",
      value: "early",
      choices: [
        { value: "early", selected: true },
        { value: "late", selected: false },
      ],
    },
  });
  input.write("\u007f\u007f\u007f");
  await turn();
  expect(events.at(-1)).toMatchObject({
    prompt: {
      phase: "input",
      query: "",
      choices: [{ value: "other" }, { value: "early" }, { value: "late" }],
    },
  });
  input.write("match\u001b[B\u001b[B\r");
  await expect(result).resolves.toBe("late");
  expect(calls).toHaveLength(3);
  expect([...calls].sort()).toEqual(["early", "late", "other"]);
});

it("prompt HackshError exposes stable prompt details", () => {
  const error = new HackshError("Input required", {
    kind: "prompt",
    reason: "non-interactive",
    prompt: { kind: "select", message: "Environment", choices: ["staging", "production"] },
  });
  expect(error).toMatchObject({
    name: "HackshError",
    detail: {
      kind: "prompt",
      reason: "non-interactive",
      prompt: { kind: "select", message: "Environment", choices: ["staging", "production"] },
    },
  });
});

describe("noninteractive prompt subprocess", () => {
  it.each([
    ["CI", { CI: "1" }],
    ["non-TTY", {}],
  ])("fails immediately in %s mode and identifies required input", async (_name, environment) => {
    const fixture = fileURLToPath(
      new URL("fixtures/prompt-noninteractive-cli.ts", import.meta.url),
    );
    const result = await new Promise<{ code: number | null; stdout: string; stderr: string }>(
      (resolve, reject) => {
        const child = spawn(process.execPath, ["--experimental-strip-types", fixture], {
          env: { ...process.env, ...environment, NODE_NO_WARNINGS: "1" },
          stdio: ["pipe", "pipe", "pipe"],
        });
        let stdout = "";
        let stderr = "";
        child.stdout.setEncoding("utf8").on("data", (chunk) => (stdout += chunk));
        child.stderr.setEncoding("utf8").on("data", (chunk) => (stderr += chunk));
        const timeout = setTimeout(() => {
          child.kill("SIGKILL");
          reject(new Error("noninteractive prompt subprocess timed out"));
        }, 2_000);
        child.once("error", reject);
        child.once("exit", (code) => {
          clearTimeout(timeout);
          resolve({ code, stdout, stderr });
        });
      },
    );

    expect(result.code).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain("non-interactive");
    expect(result.stderr).toContain("Environment");
    expect(result.stderr).toContain("staging");
    expect(result.stderr).toContain("production");
    expect(result.stderr).not.toContain('{"type":');
    expect(result.stderr).not.toContain("\u001b[");
  });
});

describe("password prompt", () => {
  function promptWatcher(events: PrintEvent[]) {
    const waiters = new Map<string, Array<() => void>>();
    const active = new Set<string>();
    const printer = {
      print(event: PrintEvent) {
        events.push(event);
        if (event.type === "prompt" && event.prompt.status === "active") {
          active.add(event.prompt.message);
          const pending = waiters.get(event.prompt.message);
          if (pending) {
            waiters.delete(event.prompt.message);
            for (const resolve of pending) resolve();
          }
        }
      },
    };
    const waitForActive = (message: string): Promise<void> => {
      if (active.has(message)) return Promise.resolve();
      return new Promise<void>((resolve) => {
        const list = waiters.get(message) ?? [];
        list.push(resolve);
        waiters.set(message, list);
      });
    };
    return { printer, waitForActive };
  }

  it("reads secret verbatim without per-keystroke events or exposing value/length", async () => {
    const input = new TestInput();
    const events: PrintEvent[] = [];
    const { printer, waitForActive } = promptWatcher(events);
    const secret = "  s3cr3t-token  ";
    const command = defineCommand({
      name: "command",
      async run({ prompt }) {
        const empty = await prompt.password({ message: "Empty token" });
        const token = await prompt.password({ message: "API token" });
        const edited = await prompt.password({ message: "Unicode token" });
        expect({ empty, token, edited }).toEqual({
          empty: "",
          token: secret,
          edited: "A",
        });
      },
    });

    const result = runCommand(command, [], {
      stdin: input,
      stderr: terminalOutput,
      printer,
      env: {},
    });
    await waitForActive("Empty token");
    input.write("\r");
    await waitForActive("API token");
    input.write(`${secret}\r`);
    await waitForActive("Unicode token");
    input.write("A😀\u007f\r");

    await result;
    const promptEvents = events.filter((event) => event.type === "prompt");
    // Only active + submitted per password prompt (no per-keystroke events)
    expect(promptEvents).toEqual([
      { type: "prompt", prompt: { kind: "password", message: "Empty token", status: "active" } },
      { type: "prompt", prompt: { kind: "password", message: "Empty token", status: "submitted" } },
      { type: "prompt", prompt: { kind: "password", message: "API token", status: "active" } },
      { type: "prompt", prompt: { kind: "password", message: "API token", status: "submitted" } },
      { type: "prompt", prompt: { kind: "password", message: "Unicode token", status: "active" } },
      {
        type: "prompt",
        prompt: { kind: "password", message: "Unicode token", status: "submitted" },
      },
    ]);
    const serialized = JSON.stringify(events);
    expect(serialized).not.toContain("s3cr3t");
    expect(serialized).not.toContain(String(secret.length));
    expect(input.isRaw).toBe(false);
    expect(input.listenerCount("keypress")).toBe(0);
  });

  it.each([
    ["single-chunk multi-line paste", ["LINE1-SECRET\nLINE2-SECRET\nLINE3-SECRET"]],
    ["split-chunk multi-line paste", ["LINE1-SECRET\nLINE2-", "SECRET\nLINE3-SECRET"]],
    ["split CRLF multi-line paste", ["LINE1-SECRET\r", "\nLINE3-SECRET"]],
  ] as const)(
    "discards trailing bytes after %s so secrets never leak to later prompts",
    async (_label, chunks) => {
      const input = new TestInput();
      const events: PrintEvent[] = [];
      const { printer, waitForActive } = promptWatcher(events);
      let observed: { secret: string; proceed: boolean; name: string } | undefined;
      const command = defineCommand({
        name: "command",
        async run({ prompt }) {
          const secret = await prompt.password({ message: "API token" });
          const proceed = await prompt.confirm({ message: "Continue?", initialValue: true });
          const name = await prompt.text({ message: "Name" });
          observed = { secret, proceed, name };
        },
      });

      const result = runCommand(command, [], {
        stdin: input,
        stderr: terminalOutput,
        printer,
        env: {},
      });
      await waitForActive("API token");
      for (const [index, chunk] of chunks.entries()) {
        if (index > 0) await turn();
        input.write(chunk);
      }
      await waitForActive("Continue?");
      input.write("\r");
      await waitForActive("Name");
      input.write("safe-name\r");

      await result;
      expect(observed).toEqual({ secret: "LINE1-SECRET", proceed: true, name: "safe-name" });
      const serialized = JSON.stringify(events);
      expect(serialized).not.toContain("LINE1-SECRET");
      expect(serialized).not.toContain("LINE2-");
      expect(serialized).not.toContain("LINE3-SECRET");
    },
  );

  it.each([
    ["cancel", "\u0003", "cancelled"],
    ["Ctrl-D", "\u0004", "eof"],
  ] as const)(
    "drains trailing paste bytes after %s before the next prompt",
    async (_label, terminator, expectedReason) => {
      const input = new TestInput();
      const events: PrintEvent[] = [];
      const { printer, waitForActive } = promptWatcher(events);
      let nextValue = "";
      const command = defineCommand({
        name: "command",
        async run({ prompt }) {
          await expect(prompt.password({ message: "API token" })).rejects.toMatchObject({
            detail: { kind: "prompt", reason: expectedReason, prompt: { kind: "password" } },
          });
          nextValue = await prompt.text({ message: "Next" });
        },
      });

      const result = runCommand(command, [], {
        stdin: input,
        stderr: terminalOutput,
        printer,
        env: {},
      });
      await waitForActive("API token");
      input.write(`SECRET-A${terminator}TRAIL-1`);
      await turn();
      input.write("TRAIL-2");
      await waitForActive("Next");
      input.write("clean\r");

      await result;
      expect(nextValue).toBe("clean");
      const serialized = JSON.stringify(events);
      expect(serialized).not.toContain("SECRET-A");
      expect(serialized).not.toContain("TRAIL-1");
      expect(serialized).not.toContain("TRAIL-2");
    },
  );

  it("handles cancel, eof, abort, overlapping, non-interactive, and invalid options without leaking secret", async () => {
    const secret = "top-secret-999";

    // Ctrl-C cancel
    {
      const input = new TestInput();
      const events: PrintEvent[] = [];
      const command = defineCommand({
        name: "command",
        async run({ prompt }) {
          await prompt.password({ message: "Secret" });
        },
      });
      const pending = reported((onError) =>
        runCommand(command, [], {
          stdin: input,
          stderr: terminalOutput,
          printer: { print: (event) => void events.push(event) },
          env: {},
          onError,
        }),
      );
      await turn();
      input.write(`${secret}\u0003`);
      const error = await pending.catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(HackshError);
      expect((error as HackshError).detail).toMatchObject({
        kind: "prompt",
        reason: "cancelled",
        prompt: { kind: "password", message: "Secret" },
      });
      expect(JSON.stringify(summarizeError(error))).not.toContain(secret);
      expect(JSON.stringify(events)).not.toContain(secret);
      expect(input.isRaw).toBe(false);
    }

    // Escape cancel + terminal lock released for next prompt
    {
      const input = new TestInput();
      let onFallbackReady: (() => void) | undefined;
      const fallbackReady = new Promise<void>((resolve) => {
        onFallbackReady = resolve;
      });
      const command = defineCommand({
        name: "command",
        async run({ prompt }) {
          await expect(prompt.password({ message: "Secret" })).rejects.toMatchObject({
            detail: { kind: "prompt", reason: "cancelled", prompt: { kind: "password" } },
          });
          const next = await prompt.text({ message: "Fallback" });
          expect(next).toBe("ok");
        },
      });
      const pending = runCommand(command, [], {
        stdin: input,
        stderr: terminalOutput,
        printer: {
          print(event) {
            if (
              event.type === "prompt" &&
              event.prompt.kind === "text" &&
              event.prompt.message === "Fallback" &&
              event.prompt.status === "active"
            ) {
              onFallbackReady?.();
            }
          },
        },
        env: {},
      });
      await turn();
      input.write("partial\u001b");
      await fallbackReady;
      input.write("ok\r");
      await pending;
    }

    // Ctrl-D EOF
    {
      const input = new TestInput();
      const command = defineCommand({
        name: "command",
        async run({ prompt }) {
          await prompt.password({ message: "Secret" });
        },
      });
      const pending = reported((onError) =>
        runCommand(command, [], {
          stdin: input,
          stderr: terminalOutput,
          printer: { print: () => undefined },
          env: {},
          onError,
        }),
      );
      await turn();
      input.write(`${secret}\u0004`);
      await expect(pending).rejects.toMatchObject({
        detail: { kind: "prompt", reason: "eof", prompt: { kind: "password", message: "Secret" } },
      });
    }

    // AbortSignal
    {
      const input = new TestInput();
      const abort = new AbortController();
      const command = defineCommand({
        name: "command",
        async run({ prompt }) {
          await prompt.password({ message: "Secret" });
        },
      });
      const pending = reported((onError) =>
        runCommand(command, [], {
          stdin: input,
          stderr: terminalOutput,
          printer: { print: () => undefined },
          env: {},
          signal: abort.signal,
          onError,
        }),
      );
      await turn();
      input.write(secret);
      abort.abort(new Error("stop"));
      await expect(pending).rejects.toMatchObject({
        detail: { kind: "prompt", reason: "aborted", prompt: { kind: "password" } },
      });
    }

    // Overlapping prompt
    {
      const input = new TestInput();
      const command = defineCommand({
        name: "command",
        async run({ prompt }) {
          const first = prompt.password({ message: "First" });
          await expect(prompt.password({ message: "Second" })).rejects.toMatchObject({
            detail: { kind: "prompt", reason: "overlapping", prompt: { kind: "password" } },
          });
          input.write("done\r");
          expect(await first).toBe("done");
        },
      });
      await runCommand(command, [], {
        stdin: input,
        stderr: terminalOutput,
        printer: { print: () => undefined },
        env: {},
      });
    }

    // Non-interactive
    {
      const command = defineCommand({
        name: "command",
        async run({ prompt }) {
          await prompt.password({ message: "API token" });
        },
      });
      await expect(
        reported((onError) =>
          runCommand(command, [], {
            stdin: new TestInput(),
            stderr: terminalOutput,
            printer: { print: () => undefined },
            env: { CI: "1" },
            onError,
          }),
        ),
      ).rejects.toMatchObject({
        detail: {
          kind: "prompt",
          reason: "non-interactive",
          nonInteractiveReason: "ci",
          prompt: { kind: "password", message: "API token" },
        },
      });
    }

    // Invalid options (empty message)
    {
      const command = defineCommand({
        name: "command",
        async run({ prompt }) {
          await prompt.password({ message: "" });
        },
      });
      await expect(
        reported((onError) =>
          runCommand(command, [], {
            stdin: new TestInput(),
            stderr: terminalOutput,
            printer: { print: () => undefined },
            env: {},
            onError,
          }),
        ),
      ).rejects.toMatchObject({
        detail: { kind: "prompt", reason: "invalid-options", prompt: { kind: "password" } },
      });
    }
  });
});

describe("multiselect prompt", () => {
  it("supports stable sortBy, initialValues, display-order result, empty submit, and min/max bounds", async () => {
    const input = new TestInput();
    const events: PrintEvent[] = [];
    const command = defineCommand({
      name: "command",
      async run({ prompt }) {
        // Stable sortBy + return in display order independent of toggle order
        const sorted = await prompt.multiselect({
          message: "Packages",
          options: [
            { value: "cli", priority: 2 },
            { value: "core", priority: 1 },
            { value: "utils", priority: 1 },
          ],
          sortBy: (item) => item.priority,
        });
        expectTypeOf(sorted).toEqualTypeOf<("cli" | "core" | "utils")[]>();
        // Display order: core (0), utils (1), cli (2).
        // Toggle cli (2), then core (0) -> result must be ["core", "cli"]
        expect(sorted).toEqual(["core", "cli"]);

        // Empty array submission when min defaults to 0
        const empty = await prompt.multiselect({
          message: "Optional",
          options: [{ value: "a" }, { value: "b" }],
        });
        expect(empty).toEqual([]);

        // min/max bounds: start with < min (allowed), try Enter (< min warns), try adding > max (warns), unselect (allowed), submit
        const bounded = await prompt.multiselect({
          message: "Bounded",
          options: [{ value: "a" }, { value: "b" }, { value: "c" }],
          initialValues: ["b"],
          min: 2,
          max: 2,
        });
        expect(bounded).toEqual(["a", "c"]);
      },
    });

    const result = runCommand(command, [], {
      stdin: input,
      stderr: terminalOutput,
      printer: { print: (event) => void events.push(event) },
      env: {},
    });
    await turn();
    // 1. sorted: down, down (cursor=2 cli), space (select cli), down (wrap to 0 core), space (select core), enter
    input.write("\u001b[B\u001b[B \u001b[B \r");
    await turn();
    // 2. empty: enter immediately
    input.write("\r");
    await turn();
    // 3. bounded (initial: ["b"], min: 2, max: 2, cursor at 0 "a"):
    //    Enter -> warns (< min 2)
    //    Space -> selects "a" (now ["a", "b"])
    //    Down, Down -> cursor at 2 "c"
    //    Space -> warns (> max 2), selection unchanged ["a", "b"]
    //    Up -> cursor at 1 "b"
    //    Space -> unselects "b" (always allowed, now ["a"])
    //    Down -> cursor at 2 "c"
    //    Space -> selects "c" (now ["a", "c"])
    //    Enter -> submits ["a", "c"]
    input.write("\r \u001b[B\u001b[B \u001b[A \u001b[B \r");

    await result;
    const boundedErrors = events.flatMap((event) =>
      event.type === "prompt" &&
      event.prompt.kind === "multiselect" &&
      event.prompt.message === "Bounded" &&
      event.prompt.status === "error"
        ? [event.prompt.error]
        : [],
    );
    expect(boundedErrors).toEqual(["Select at least 2 options", "Select at most 2 options"]);
    expect(input.isRaw).toBe(false);
  });

  it("rejects invalid multiselect options before starting input", async () => {
    const cases: Array<Parameters<PromptController["multiselect"]>[0]> = [
      { message: "", options: [{ value: "a" }] },
      { message: "Empty", options: [] },
      { message: "Duplicate", options: [{ value: "a" }, { value: "a" }] },
      { message: "Neg min", options: [{ value: "a" }], min: -1 },
      { message: "Float min", options: [{ value: "a" }], min: 0.5 },
      { message: "NaN max", options: [{ value: "a" }], max: Number.NaN },
      { message: "Min > max", options: [{ value: "a" }, { value: "b" }], min: 2, max: 1 },
      { message: "Max > len", options: [{ value: "a" }], max: 2 },
      {
        message: "Unknown initial",
        options: [{ value: "a" }],
        initialValues: ["missing" as "a"],
      },
      {
        message: "Duplicate initial",
        options: [{ value: "a" }, { value: "b" }],
        initialValues: ["a", "a"],
      },
      {
        message: "Initial > max",
        options: [{ value: "a" }, { value: "b" }],
        initialValues: ["a", "b"],
        max: 1,
      },
    ];

    for (const options of cases) {
      const command = defineCommand({
        name: "command",
        async run({ prompt }) {
          await prompt.multiselect(options);
        },
      });
      await expect(
        reported((onError) =>
          runCommand(command, [], {
            stdin: new TestInput(),
            stderr: terminalOutput,
            printer: { print: () => undefined },
            env: { CI: "1" },
            onError,
          }),
        ),
      ).rejects.toMatchObject({
        detail: {
          kind: "prompt",
          reason: "invalid-options",
          prompt: { kind: "multiselect" },
        },
      });
    }
  });

  it("rejects non-interactive multiselect and releases terminal lock on cancel", async () => {
    const nonInteractive = defineCommand({
      name: "command",
      async run({ prompt }) {
        await prompt.multiselect({
          message: "Packages",
          options: [{ value: "cli" }, { value: "core" }],
          initialValues: ["cli"],
        });
      },
    });
    await expect(
      reported((onError) =>
        runCommand(nonInteractive, [], {
          stdin: new TestInput(),
          stderr: terminalOutput,
          printer: { print: () => undefined },
          env: { CI: "1" },
          onError,
        }),
      ),
    ).rejects.toMatchObject({
      detail: {
        kind: "prompt",
        reason: "non-interactive",
        nonInteractiveReason: "ci",
        prompt: { kind: "multiselect", message: "Packages", choices: ["cli", "core"] },
      },
    });

    const input = new TestInput();
    const cancelAndContinue = defineCommand({
      name: "command",
      async run({ prompt }) {
        await expect(
          prompt.multiselect({
            message: "Packages",
            options: [{ value: "cli" }, { value: "core" }],
          }),
        ).rejects.toMatchObject({
          detail: { kind: "prompt", reason: "cancelled", prompt: { kind: "multiselect" } },
        });
        const next = await prompt.confirm({ message: "Continue?" });
        expect(next).toBe(true);
      },
    });
    const pending = runCommand(cancelAndContinue, [], {
      stdin: input,
      stderr: terminalOutput,
      printer: { print: () => undefined },
      env: {},
    });
    await turn();
    input.write("\u0003");
    await turn();
    input.write("y");
    await pending;
    expect(input.isRaw).toBe(false);
  });
});
