import { getEventListeners } from "node:events";
import { PassThrough } from "node:stream";
import type { PrintEvent } from "@hacksh/plain-printer";
import { describe, expect, it } from "vite-plus/test";
import { PromptController, TerminalLock } from "./index.ts";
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

async function turn(): Promise<void> {
  await new Promise<void>((resolve) => setImmediate(resolve));
}

describe("autocomplete prompts", () => {
  it("requires selection, clamps navigation, and edits the query from either phase", async () => {
    const input = new TestInput();
    const events: PrintEvent[] = [];
    let onInput: (() => void) | undefined;
    const prompt = new PromptController({
      interactive: true,
      input,
      print: async (event) => {
        events.push(event);
        if (
          event.type === "prompt" &&
          event.prompt.kind === "autocomplete" &&
          event.prompt.phase === "input"
        ) {
          onInput?.();
        }
      },
      terminal: new TerminalLock(),
      signal: new AbortController().signal,
    });
    const result = prompt.autocomplete({
      message: "Language",
      options: [{ value: "alpha" }, { value: "beta" }],
    });
    const latest = () => {
      const event = events.at(-1);
      if (event?.type !== "prompt" || event.prompt.kind !== "autocomplete") {
        throw new Error("Expected autocomplete state");
      }
      return event.prompt;
    };
    await turn();
    input.write("\r\u001b[A\u001bOP\t");
    await turn();
    expect(events).toHaveLength(1);
    input.write("\u001b[B\u001b[B\u001b[B");
    await turn();
    expect(latest()).toMatchObject({ phase: "select", value: "beta", status: "active" });
    input.write("\u001b[A\u001b[A\u001b[A");
    await turn();
    expect(latest()).toMatchObject({ phase: "input", query: "" });
    expect(latest()).not.toHaveProperty("value");
    input.write("\u001b[Bz\r\u001b[B");
    await turn();
    expect(latest()).toMatchObject({ phase: "input", query: "z", choices: [], status: "active" });
    input.write("\u007f\u001b[B\u007f");
    await turn();
    expect(latest()).toMatchObject({
      phase: "input",
      query: "",
      choices: [{ selected: false }, { selected: false }],
    });
    let escaped = false;
    onInput = () => {
      escaped = true;
    };
    input.write("\u001b[B\u001b");
    await expect.poll(() => escaped).toBe(true);
    expect(latest()).toMatchObject({ phase: "input", query: "", status: "active" });
    expect(latest()).not.toHaveProperty("value");
    input.write("b\u001b[Bet");
    await turn();
    expect(latest()).toMatchObject({ phase: "input", query: "bet", choices: [{ value: "beta" }] });
    input.write("\u001b[B\r");
    await expect(result).resolves.toBe("beta");
  });

  it.each(["e\u0301", "👨‍👩‍👧‍👦", "🇯🇵"])("removes the complete final grapheme %s", async (grapheme) => {
    const input = new TestInput();
    const events: PrintEvent[] = [];
    const prompt = new PromptController({
      interactive: true,
      input,
      print: async (event) => void events.push(event),
      terminal: new TerminalLock(),
      signal: new AbortController().signal,
    });
    const result = prompt.autocomplete({
      message: "Value",
      options: [{ value: "A" }],
    });
    await turn();
    input.write(`A${grapheme}\u007f\u001b[B\r`);
    await expect(result).resolves.toBe("A");
    expect(events.at(-1)).toMatchObject({
      prompt: { query: "A", status: "submitted", value: "A" },
    });
  });

  it.each([
    ["escape", "\u001b", "cancelled"],
    ["Ctrl-C in selection", "\u001b[B\u0003", "cancelled"],
    ["Ctrl-D in selection", "\u001b[B\u0004", "eof"],
  ])("handles %s through the shared lifecycle", async (_name, sequence, reason) => {
    const input = new TestInput();
    const events: PrintEvent[] = [];
    const terminal = new TerminalLock();
    const prompt = new PromptController({
      interactive: true,
      input,
      print: async (event) => void events.push(event),
      terminal,
      signal: new AbortController().signal,
    });
    const result = prompt.autocomplete({ message: "Value", options: [{ value: "one" }] });
    await turn();
    input.write(sequence);
    await expect(result).rejects.toMatchObject({
      detail: {
        kind: "prompt",
        reason,
        prompt: { kind: "autocomplete", message: "Value", choices: ["one"] },
      },
    });
    expect(input.rawModes).toEqual([true, false]);
    expect(input.listenerCount("data")).toBe(0);
    expect(events.at(-1)).toMatchObject({ prompt: { kind: "autocomplete", status: "closed" } });
    expect(terminal.owner).toBeUndefined();
  });

  it.each(["non-interactive", "pre-aborted", "aborted", "input-error", "printer-error"] as const)(
    "handles %s without leaking input listeners or the terminal",
    async (failure) => {
      const input = new TestInput();
      const events: PrintEvent[] = [];
      const abort = new AbortController();
      const terminal = new TerminalLock();
      const cause = new Error("failed");
      if (failure === "pre-aborted") abort.abort(cause);
      const prompt = new PromptController({
        interactive: failure !== "non-interactive",
        input,
        print: async (event) => {
          events.push(event);
          if (failure === "printer-error") throw cause;
        },
        terminal,
        signal: abort.signal,
      });
      const result = prompt.autocomplete({ message: "Value", options: [{ value: "one" }] });
      const rejection = expect(result).rejects.toMatchObject({
        detail: {
          kind: "prompt",
          reason: failure === "pre-aborted" ? "aborted" : failure,
          prompt: { kind: "autocomplete", message: "Value", choices: ["one"] },
        },
        ...(failure === "non-interactive" ? {} : { cause }),
      });
      if (failure === "aborted" || failure === "input-error") {
        await turn();
        if (failure === "aborted") abort.abort(cause);
        else input.emit("error", cause);
      }
      await rejection;
      expect(input.isRaw).toBe(false);
      expect(input.listenerCount("data")).toBe(0);
      expect(getEventListeners(abort.signal, "abort")).toHaveLength(0);
      expect(terminal.owner).toBeUndefined();
      if (failure === "non-interactive" || failure === "pre-aborted") {
        expect(events).toEqual([]);
        expect(input.rawModes).toEqual([]);
      } else {
        expect(events.at(-1)).toMatchObject({ prompt: { status: "closed" } });
        expect(input.rawModes).toEqual([true, false]);
      }
    },
  );

  it.each(["redraw", "submitted"] as const)(
    "closes after a %s printer failure and preserves the original cause",
    async (stage) => {
      const input = new TestInput();
      const events: PrintEvent[] = [];
      const terminal = new TerminalLock();
      const cause = new Error("write failed");
      const prompt = new PromptController({
        interactive: true,
        input,
        print: async (event) => {
          events.push(event);
          if (
            event.type === "prompt" &&
            (stage === "redraw" ? events.length === 2 : event.prompt.status === "submitted")
          ) {
            throw cause;
          }
          if (event.type === "prompt" && event.prompt.status === "closed") {
            throw new Error("closing write also failed");
          }
        },
        terminal,
        signal: new AbortController().signal,
      });
      const result = prompt.autocomplete({ message: "Value", options: [{ value: "one" }] });
      await turn();
      input.write(stage === "redraw" ? "o" : "\u001b[B\r");
      await expect(result).rejects.toMatchObject({
        detail: { kind: "prompt", reason: "printer-error" },
        cause,
      });
      expect(events.at(-1)).toMatchObject({ prompt: { status: "closed" } });
      expect(input.rawModes).toEqual([true, false]);
      expect(input.listenerCount("data")).toBe(0);
      expect(terminal.owner).toBeUndefined();
    },
  );

  it("shares the terminal lock and preserves type-ahead for the next prompt", async () => {
    const input = new TestInput();
    const prompt = new PromptController({
      interactive: true,
      input,
      print: async () => undefined,
      terminal: new TerminalLock(),
      signal: new AbortController().signal,
    });
    const result = prompt.autocomplete({ message: "Value", options: [{ value: "one" }] });
    await expect(prompt.text({ message: "Overlap" })).rejects.toMatchObject({
      detail: { kind: "prompt", reason: "overlapping" },
    });
    input.write("\u001b[B\rnext\r");
    await expect(result).resolves.toBe("one");
    await expect(prompt.text({ message: "Next" })).resolves.toBe("next");
    expect(input.rawModes).toEqual([true, false, true, false]);
  });

  it.each([
    { message: "", options: [{ value: "one" }] },
    { message: "Value", options: [] },
    { message: "Value", options: [{ value: "same" }, { value: "same" }] },
    { message: "Value", options: [{ value: "" }] },
    { message: "Value", options: [{ value: "one", label: 1 }] },
    { message: "Value", options: [{ value: "one", hint: false }] },
    { message: "Value", options: [null] },
    { message: "Value", options: "invalid" },
    { message: "Value", options: [{ value: "one" }], placeholder: 1 },
  ])("validates options before acquiring input: %j", async (options) => {
    const input = new TestInput();
    const events: PrintEvent[] = [];
    const prompt = new PromptController({
      interactive: true,
      input,
      print: async (event) => void events.push(event),
      terminal: new TerminalLock(),
      signal: new AbortController().signal,
    });
    await expect(
      prompt.autocomplete(options as Parameters<typeof prompt.autocomplete>[0]),
    ).rejects.toMatchObject({
      detail: { kind: "prompt", reason: "invalid-options", prompt: { kind: "autocomplete" } },
    });
    expect(input.rawModes).toEqual([]);
    expect(events).toEqual([]);
  });
});
