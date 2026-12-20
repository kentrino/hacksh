import { PassThrough } from "node:stream";
import type { PrintEvent, TerminalInput } from "@hacksh/printer";
import { describe, expect, it } from "vite-plus/test";
import { z } from "zod";
import {
  createStdin,
  createWait,
  MouseReports,
  PromptController,
  TerminalLock,
  terminalInUseMessage,
  type PromptErrorOptions,
  type StdinErrorOptions,
} from "./index.ts";

class CustomStdinError extends Error {
  readonly options: StdinErrorOptions;
  constructor(message: string, options: StdinErrorOptions) {
    super(message, options);
    this.options = options;
  }
}

class CustomPromptError extends Error {
  readonly options: PromptErrorOptions;
  constructor(message: string, options: PromptErrorOptions) {
    super(message, options);
    this.options = options;
  }
}

function makeInput(text: string, isTTY = false): TerminalInput {
  const stream = new PassThrough();
  if (text.length > 0) stream.end(text);
  else stream.end();
  return Object.assign(stream, { isTTY });
}

describe("@hacksh/runtime", () => {
  it("coordinates ownership and change notifications with TerminalLock", () => {
    const lock = new TerminalLock();
    const seen: (string | undefined)[] = [];
    lock.onChange = () => seen.push(lock.owner);

    expect(lock.owner).toBeUndefined();
    expect(lock.acquire("exec")).toBe(true);
    expect(lock.owner).toBe("exec");
    expect(lock.acquire("prompt")).toBe(false);
    expect(terminalInUseMessage(lock.owner)).toBe("A command is using the terminal");

    lock.release();
    expect(lock.owner).toBeUndefined();
    expect(lock.acquire("stdin")).toBe(true);
    expect(terminalInUseMessage(lock.owner)).toBe("Standard input is being read");

    lock.release();
    expect(terminalInUseMessage("prompt")).toBe("Another prompt is already active");
    expect(seen).toEqual(["exec", undefined, "stdin", undefined]);
  });

  it("filters SGR mouse reports across chunks in MouseReports", () => {
    const mouse = new MouseReports();
    mouse.observe("\x1b[<64;");
    expect(mouse.pending).toBe(true);

    expect(mouse.keys("10;5Mhello\x1b[<0;1;1m!").toString("utf8")).toBe("hello!");
    expect(mouse.pending).toBe(false);

    expect(mouse.keys("\x1b").toString("utf8")).toBe("");
    expect(mouse.pending).toBe(true);
    expect(mouse.flush()).toBe("\x1b");
    expect(mouse.pending).toBe(false);
  });

  it("runs createWait independently of hacksh", async () => {
    const events: PrintEvent[] = [];
    const terminal = new TerminalLock();
    const wait = createWait({
      interactive: false,
      print: async (event) => {
        events.push(event);
      },
      terminal,
      signal: new AbortController().signal,
    });

    const result = await wait(async () => "done", { message: "Loading" });
    expect(result).toBe("done");
    expect(terminal.owner).toBeUndefined();
    expect(events).toEqual([
      { type: "wait", wait: { message: "Loading", status: "active" } },
      { type: "wait", wait: { message: "Loading", status: "closed" } },
    ]);
  });

  it("reads stdin and throws custom errors from createStdin", async () => {
    const terminal = new TerminalLock();
    const signal = new AbortController().signal;
    const stdin = createStdin(makeInput('{"count": "bad"}'), terminal, signal, {
      createError: (message, options) => new CustomStdinError(message, options),
    });

    const error = await stdin
      .readJson(z.object({ count: z.number() }))
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(CustomStdinError);
    expect((error as CustomStdinError).options).toMatchObject({
      reason: "invalid-value",
      issues: [expect.objectContaining({ path: ["count"] })],
    });
    expect(terminal.owner).toBeUndefined();
  });

  it("creates custom prompt errors and avoids double-wrapping controller errors", async () => {
    const terminal = new TerminalLock();
    const input = Object.assign(new PassThrough(), { isTTY: true });
    const prompt = new PromptController({
      interactive: false,
      nonInteractiveReason: "ci",
      input,
      terminal,
      signal: new AbortController().signal,
      print: async () => undefined,
      createError: (message, options) => new CustomPromptError(message, options),
    });

    const error = await prompt.confirm({ message: "Continue?" }).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(CustomPromptError);
    expect((error as CustomPromptError).options).toMatchObject({
      reason: "non-interactive",
      nonInteractiveReason: "ci",
      prompt: { kind: "confirm", message: "Continue?" },
    });
  });
});
