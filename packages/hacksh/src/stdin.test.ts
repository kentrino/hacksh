import { getEventListeners } from "node:events";
import { PassThrough } from "node:stream";
import { describe, expect, expectTypeOf, it } from "vite-plus/test";
import { z } from "zod";
import { summarizeError } from "./errors.ts";
import { defineCommand, HackshError, runCommand, type CommandContext, type Exec } from "./index.ts";
import type { EmptyArgs } from "@hacksh/schema";
import { createPlainPrinter, type TerminalInput } from "@hacksh/plain-printer";
import { createStubExec, createStubStdin, runTestCommand } from "./testing.ts";

const quiet = { isTTY: false, write: () => undefined };
const ttyOut = { isTTY: true, write: () => undefined };

class TtyInput extends PassThrough {
  readonly isTTY = true;
  isRaw = false;

  setRawMode(mode: boolean): this {
    this.isRaw = mode;
    return this;
  }
}

function ended(text: string | Uint8Array = "", isTTY = false): PassThrough {
  const stream = new PassThrough();
  if (isTTY) Object.defineProperty(stream, "isTTY", { value: true });
  stream.end(text);
  return stream;
}

async function turn(): Promise<void> {
  await new Promise<void>((resolve) => {
    setImmediate(resolve);
  });
}

async function invoke(
  stdin: TerminalInput,
  run: (context: CommandContext<EmptyArgs>) => Promise<number | void>,
  options?: { signal?: AbortSignal; stdout?: { isTTY: boolean; write: () => undefined } },
): Promise<void> {
  await runCommand(defineCommand({ name: "command", run }), [], {
    stdin,
    stdout: options?.stdout ?? quiet,
    stderr: options?.stdout ?? quiet,
    env: {},
    signal: options?.signal,
    exec: createStubExec(() => ({ exitCode: 0 })),
  });
}

async function inherited(exec: Exec) {
  return exec("tool", [], { stdin: "inherit", reject: false });
}

async function collect<T>(values: AsyncIterable<T>): Promise<T[]> {
  const items: T[] = [];
  for await (const item of values) items.push(item);
  return items;
}

describe("context stdin", () => {
  it("reads text, empty input, and JSON from the injected stream", async () => {
    await invoke(ended(" hello \n"), async ({ stdin }) => {
      expect(stdin.isTTY).toBe(false);
      await expect(stdin.readText()).resolves.toBe(" hello \n");
    });

    await invoke(ended(""), async ({ stdin }) => {
      await expect(stdin.readText()).resolves.toBe("");
      await expect(stdin.readText()).rejects.toMatchObject({
        name: "HackshError",
        detail: { kind: "stdin", reason: "consumed" },
      });
    });

    await invoke(ended('{"a":1,"nested":{"ok":true}}'), async ({ stdin }) => {
      await expect(stdin.readJson()).resolves.toEqual({ a: 1, nested: { ok: true } });
    });

    await invoke(ended("null"), async ({ stdin }) => {
      await expect(stdin.readJson()).resolves.toBeNull();
    });

    await invoke(ended(" \n\t"), async ({ stdin, exec }) => {
      await expect(stdin.readJson()).rejects.toMatchObject({
        detail: { kind: "stdin", reason: "empty" },
      });
      await expect(inherited(exec)).resolves.toMatchObject({ status: "succeeded" });
    });
  });

  it("validates readJson with a schema and keeps the raw value out of the summary", async () => {
    await invoke(ended('{"count":2}'), async ({ stdin }) => {
      const value = await stdin.readJson(z.object({ count: z.number() }));
      expectTypeOf(value).toEqualTypeOf<{ count: number }>();
      expect(value).toEqual({ count: 2 });
    });

    await invoke(ended('{"count":"secret-token"}'), async ({ stdin }) => {
      const error = await stdin
        .readJson(z.object({ count: z.number() }))
        .then(() => {
          throw new Error("expected schema failure");
        })
        .catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(HackshError);
      expect(error).toMatchObject({
        detail: {
          kind: "stdin",
          reason: "invalid-value",
          issues: [{ path: ["count"], code: "invalid_type" }],
        },
      });
      const detail = (error as HackshError).detail;
      expect(detail.kind === "stdin" ? detail.line : undefined).toBeUndefined();
      const summary = summarizeError(error);
      expect(summary).toMatchObject({
        kind: "stdin",
        reason: "invalid-value",
        issues: [{ path: ["count"], code: "invalid_type" }],
      });
      expect(summary.properties).toBeUndefined();
      expect(JSON.stringify(summary)).not.toContain("secret-token");
    });

    await invoke(ended("{"), async ({ stdin, exec }) => {
      const error = await stdin.readJson().then(
        () => undefined,
        (caught: unknown) => caught,
      );
      expect(error).toMatchObject({ detail: { kind: "stdin", reason: "invalid-json" } });
      const detail = (error as HackshError).detail;
      expect(detail.kind === "stdin" ? detail.line : undefined).toBeUndefined();
      await expect(inherited(exec)).resolves.toMatchObject({ status: "succeeded" });
    });
  });

  it("splits lines on LF and CRLF, including chunk and UTF-8 boundaries", async () => {
    await invoke(ended(""), async ({ stdin }) => {
      await expect(collect(stdin.readLines())).resolves.toEqual([]);
    });

    await invoke(ended(""), async ({ stdin }) => {
      await expect(collect(stdin.readJsonLines())).resolves.toEqual([]);
    });

    await invoke(ended("a\nb\n"), async ({ stdin }) => {
      await expect(collect(stdin.readLines())).resolves.toEqual(["a", "b"]);
    });

    await invoke(ended("a\r\nb\r\n"), async ({ stdin }) => {
      await expect(collect(stdin.readLines())).resolves.toEqual(["a", "b"]);
    });

    await invoke(ended("a\n\n"), async ({ stdin }) => {
      await expect(collect(stdin.readLines())).resolves.toEqual(["a", ""]);
    });

    await invoke(ended("\n"), async ({ stdin }) => {
      await expect(collect(stdin.readLines())).resolves.toEqual([""]);
    });

    await invoke(ended("no-newline"), async ({ stdin }) => {
      await expect(collect(stdin.readLines())).resolves.toEqual(["no-newline"]);
    });

    const utf8 = new TextEncoder().encode("é\r\nnext\n");
    const split = new PassThrough();
    const splitRun = invoke(split, async ({ stdin }) => {
      await expect(collect(stdin.readLines())).resolves.toEqual(["é", "next"]);
    });
    await turn();
    split.write(utf8.subarray(0, 1));
    await turn();
    split.end(utf8.subarray(1));
    await splitRun;

    const crlf = new PassThrough();
    const crlfRun = invoke(crlf, async ({ stdin }) => {
      await expect(collect(stdin.readLines())).resolves.toEqual(["a", "b"]);
    });
    await turn();
    crlf.write("a\r");
    await turn();
    crlf.end("\nb");
    await crlfRun;
  });

  it("parses JSON lines, skips blanks, and reports the failing line", async () => {
    await invoke(ended('{"n":1}\n\n{"n":2}\n'), async ({ stdin }) => {
      const values = await collect(stdin.readJsonLines());
      expect(values).toEqual([{ n: 1 }, { n: 2 }]);
    });

    await invoke(ended('{"n":1}\r\n   \r\n{"n":2}\r\n'), async ({ stdin }) => {
      const values: { n: number }[] = [];
      for await (const value of stdin.readJsonLines(z.object({ n: z.number() }))) {
        expectTypeOf(value).toEqualTypeOf<{ n: number }>();
        values.push(value);
      }
      expect(values).toEqual([{ n: 1 }, { n: 2 }]);
    });

    await invoke(ended('{"n":1}\n\nnope\n'), async ({ stdin }) => {
      const seen: unknown[] = [];
      let error: unknown;
      try {
        for await (const value of stdin.readJsonLines()) seen.push(value);
      } catch (caught) {
        error = caught;
      }
      expect(seen).toEqual([{ n: 1 }]);
      expect(error).toMatchObject({ detail: { kind: "stdin", reason: "invalid-json", line: 3 } });
    });

    await invoke(ended('{"n":"x"}\n'), async ({ stdin, exec }) => {
      const error = await collect(stdin.readJsonLines(z.object({ n: z.number() }))).catch(
        (caught: unknown) => caught,
      );
      expect(error).toMatchObject({
        detail: {
          kind: "stdin",
          reason: "invalid-value",
          line: 1,
          issues: [{ path: ["n"] }],
        },
      });
      await expect(inherited(exec)).resolves.toMatchObject({
        status: "failed",
        reason: "overlapping",
      });
    });

    await invoke(ended("   \n\n"), async ({ stdin }) => {
      await expect(collect(stdin.readJsonLines())).resolves.toEqual([]);
    });
  });

  it("rejects a TTY unless allowTTY is set, without consuming the stream", async () => {
    await invoke(ended("hello", true), async ({ stdin }) => {
      expect(stdin.isTTY).toBe(true);
      await expect(stdin.readText()).rejects.toMatchObject({
        detail: { kind: "stdin", reason: "tty" },
      });
      await expect(stdin.readJson()).rejects.toMatchObject({
        detail: { kind: "stdin", reason: "tty" },
      });
      await expect(stdin.readText({ allowTTY: true })).resolves.toBe("hello");
    });
  });

  it("rejects a second read and an overlapping read", async () => {
    const stream = new PassThrough();
    await invoke(stream, async ({ stdin }) => {
      const first = stdin.readText();
      await turn();
      await expect(stdin.readLines()[Symbol.asyncIterator]().next()).rejects.toMatchObject({
        detail: { kind: "stdin", reason: "overlapping" },
      });
      stream.end("once");
      await expect(first).resolves.toBe("once");
      await expect(stdin.readJson()).rejects.toMatchObject({
        detail: { kind: "stdin", reason: "consumed" },
      });
    });
  });

  it("aborts before a read and during a read, then releases the stream", async () => {
    const reason = new Error("stop");
    const early = new AbortController();
    const earlyStream = new PassThrough();
    await invoke(
      earlyStream,
      async ({ stdin }) => {
        early.abort(reason);
        await expect(stdin.readText()).rejects.toMatchObject({
          detail: { kind: "stdin", reason: "aborted" },
          cause: reason,
        });
        expect(earlyStream.listenerCount("data")).toBe(0);
        expect(getEventListeners(early.signal, "abort")).toEqual([]);
      },
      { signal: early.signal },
    );

    const mid = new AbortController();
    const stream = new PassThrough();
    let pauses = 0;
    const pause = stream.pause.bind(stream);
    stream.pause = () => {
      pauses += 1;
      return pause();
    };
    await invoke(
      stream,
      async ({ stdin, exec }) => {
        const reading = stdin.readText();
        await turn();
        mid.abort(reason);
        await expect(reading).rejects.toMatchObject({
          detail: { kind: "stdin", reason: "aborted" },
          cause: reason,
        });
        expect(stream.listenerCount("data")).toBe(0);
        expect(stream.listenerCount("end")).toBe(0);
        expect(stream.listenerCount("error")).toBe(0);
        expect(stream.listenerCount("close")).toBe(0);
        expect(getEventListeners(mid.signal, "abort")).toEqual([]);
        expect(pauses).toBeGreaterThan(0);
        await expect(stdin.readText()).rejects.toMatchObject({
          detail: { kind: "stdin", reason: "consumed" },
        });
        await expect(inherited(exec)).resolves.toMatchObject({
          status: "failed",
          reason: "aborted",
        });
      },
      { signal: mid.signal },
    );
  });

  it("fails a stream error without leaving listeners attached", async () => {
    const stream = new PassThrough();
    const failure = new Error("boom");
    await invoke(stream, async ({ stdin }) => {
      const reading = stdin.readText();
      await turn();
      stream.emit("error", failure);
      await expect(reading).rejects.toMatchObject({
        detail: { kind: "stdin", reason: "input-error" },
        cause: failure,
      });
      expect(stream.listenerCount("data")).toBe(0);
      expect(stream.listenerCount("error")).toBe(0);
      expect(stream.listenerCount("close")).toBe(0);
    });
  });

  it("finishes a stream that already ended and rejects one that closed early", async () => {
    const consumed = new PassThrough();
    consumed.end("hello");
    await invoke(consumed, async ({ stdin }) => {
      await expect(stdin.readText()).resolves.toBe("hello");
    });
    await invoke(consumed, async ({ stdin }) => {
      await expect(stdin.readText()).resolves.toBe("");
    });
    await invoke(consumed, async ({ stdin }) => {
      await expect(collect(stdin.readLines())).resolves.toEqual([]);
    });
    await invoke(consumed, async ({ stdin }) => {
      await expect(stdin.readJson()).rejects.toMatchObject({
        detail: { kind: "stdin", reason: "empty" },
      });
    });

    const destroyed = new PassThrough();
    destroyed.destroy();
    await invoke(destroyed, async ({ stdin }) => {
      await expect(stdin.readText()).rejects.toMatchObject({
        detail: { kind: "stdin", reason: "input-error" },
        message: "Standard input closed before it ended",
      });
      expect(destroyed.listenerCount("data")).toBe(0);
      expect(destroyed.listenerCount("close")).toBe(0);
    });

    const mid = new PassThrough();
    await invoke(mid, async ({ stdin }) => {
      const reading = stdin.readText();
      await turn();
      mid.write("partial");
      mid.destroy();
      await expect(reading).rejects.toMatchObject({
        detail: { kind: "stdin", reason: "input-error" },
        message: "Standard input closed before it ended",
      });
      expect(mid.listenerCount("close")).toBe(0);
    });

    const broken = new PassThrough();
    const failure = new Error("boom");
    await invoke(broken, async ({ stdin }) => {
      const reading = stdin.readText();
      await turn();
      broken.destroy(failure);
      await expect(reading).rejects.toMatchObject({
        detail: { kind: "stdin", reason: "input-error" },
        cause: failure,
      });
      expect(broken.listenerCount("close")).toBe(0);
    });
  });

  it("shares the terminal lock and blocks inherited stdin after a partial read", async () => {
    const input = new TtyInput();
    const exec = createStubExec(() => ({ exitCode: 0 }));
    await runCommand(
      defineCommand({
        name: "command",
        async run({ stdin, prompt, exec: runExec }) {
          const iterator = stdin.readLines({ allowTTY: true })[Symbol.asyncIterator]();
          const pending = iterator.next();
          await turn();
          await expect(prompt.text({ message: "Name" })).rejects.toMatchObject({
            name: "HackshError",
            detail: { kind: "prompt", reason: "overlapping" },
            message: "Standard input is being read",
          });
          await expect(
            runExec("tool", [], { stdin: "inherit", reject: false }),
          ).resolves.toMatchObject({ status: "failed", reason: "overlapping" });
          await expect(
            runExec("tool", [], { stdout: "inherit", reject: false }),
          ).resolves.toMatchObject({ status: "failed", reason: "overlapping" });
          input.end("one\ntwo\n");
          await pending;
          await iterator.return?.();
        },
      }),
      [],
      { stdin: input, stdout: ttyOut, stderr: ttyOut, env: {}, exec },
    );

    const held = new PassThrough();
    await invoke(held, async ({ stdin, prompt, exec: runExec }) => {
      const iterator = stdin.readLines()[Symbol.asyncIterator]();
      const pending = iterator.next();
      await turn();
      held.write("one\ntwo\n");
      await expect(pending).resolves.toEqual({ value: "one", done: false });
      await iterator.return?.();
      expect(held.listenerCount("data")).toBe(0);
      await expect(inherited(runExec)).resolves.toMatchObject({
        status: "failed",
        reason: "overlapping",
      });
      await expect(stdin.readText()).rejects.toMatchObject({
        detail: { kind: "stdin", reason: "consumed" },
      });
      await expect(
        runExec("tool", [], { stdout: "inherit", reject: false }),
      ).resolves.toMatchObject({
        status: "succeeded",
      });
      await expect(prompt.text({ message: "Later" })).rejects.toMatchObject({
        detail: { kind: "prompt", reason: "non-interactive" },
      });
    });

    await invoke(ended("done\n"), async ({ stdin, exec: runExec }) => {
      await expect(collect(stdin.readLines())).resolves.toEqual(["done"]);
      await expect(inherited(runExec)).resolves.toMatchObject({ status: "succeeded" });
    });

    await invoke(ended(""), async ({ stdin, exec: runExec }) => {
      await expect(stdin.readJson()).rejects.toMatchObject({
        detail: { kind: "stdin", reason: "empty" },
      });
      await expect(inherited(runExec)).resolves.toMatchObject({ status: "succeeded" });
    });
  });

  it("rejects stdin while a prompt holds the terminal", async () => {
    const input = new TtyInput();
    await runCommand(
      defineCommand({
        name: "command",
        async run({ stdin, prompt }) {
          const answer = prompt.text({ message: "Name" });
          await turn();
          await expect(stdin.readText({ allowTTY: true })).rejects.toMatchObject({
            detail: { kind: "stdin", reason: "overlapping" },
            message: "Standard input cannot be read while a prompt is active",
          });
          input.write("ok\r");
          await expect(answer).resolves.toBe("ok");
          input.end();
          await expect(stdin.readText({ allowTTY: true })).resolves.toBe("");
        },
      }),
      [],
      { stdin: input, stdout: ttyOut, stderr: ttyOut, env: {} },
    );
  });

  it("reports stdin validation failures with a readable path and without usage", async () => {
    const schema = z.object({ items: z.array(z.number({ error: "Expected a number" })) });
    const result = await runTestCommand(
      defineCommand({
        name: "command",
        async run({ stdin }) {
          await collect(stdin.readJsonLines(schema));
        },
      }),
      [],
      { stdin: '{"items":[1]}\n{"items":["bad"]}\n' },
    );
    expect(result.exitCode).toBe(1);
    expect(result.error).toBeInstanceOf(HackshError);
    expect(result.error?.detail.kind).toBe("stdin");
    expect(result.events.map((event) => event.type)).toEqual(["error"]);
    expect(result.events[0]).toMatchObject({
      type: "error",
      error: {
        kind: "stdin",
        reason: "invalid-value",
        name: "HackshError",
        line: 2,
        issues: [{ message: "Expected a number", path: ["items", 0], code: "invalid_type" }],
      },
    });

    const stderr: string[] = [];
    const pretty = createPlainPrinter({
      color: false,
      symbols: "unicode",
      stdout: { write: () => undefined },
      stderr: { write: (value) => void stderr.push(String(value)) },
    });
    for (const event of result.events) await pretty.print(event);
    const text = stderr.join("");
    expect(text).toContain("Invalid value on line 2");
    expect(text).toContain("reason: invalid-value");
    expect(text).toContain("line: 2");
    expect(text).toContain("items.0: Expected a number");
    expect(text).not.toContain("Usage");
  });

  it("accepts stub stdin from runTestCommand and createStubStdin", async () => {
    await runTestCommand(
      defineCommand({
        name: "command",
        async run({ stdin }) {
          await expect(stdin.readText()).resolves.toBe("");
          expect(stdin.isTTY).toBe(false);
        },
      }),
      [],
    );

    await runTestCommand(
      defineCommand({
        name: "command",
        async run({ stdin }) {
          await expect(stdin.readText()).resolves.toBe("plain");
        },
      }),
      [],
      { stdin: "plain" },
    );

    await runTestCommand(
      defineCommand({
        name: "command",
        async run({ stdin }) {
          await expect(stdin.readJson(z.object({ ok: z.boolean() }))).resolves.toEqual({
            ok: true,
          });
        },
      }),
      [],
      { stdin: JSON.stringify({ ok: true }) },
    );

    await runTestCommand(
      defineCommand({
        name: "command",
        async run({ stdin }) {
          await expect(collect(stdin.readLines())).resolves.toEqual(["a", "b"]);
        },
      }),
      [],
      { stdin: ["a", "b"].join("\n") },
    );

    await runTestCommand(
      defineCommand({
        name: "command",
        async run({ stdin }) {
          await expect(collect(stdin.readJsonLines())).resolves.toEqual([{ n: 1 }, { n: 2 }]);
        },
      }),
      [],
      { stdin: [{ n: 1 }, { n: 2 }].map((line) => JSON.stringify(line)).join("\n") },
    );

    await runTestCommand(
      defineCommand({
        name: "command",
        async run({ stdin }) {
          expect(stdin.isTTY).toBe(true);
          await expect(stdin.readText()).rejects.toMatchObject({
            detail: { kind: "stdin", reason: "tty" },
          });
          await expect(stdin.readText({ allowTTY: true })).resolves.toBe("tty");
        },
      }),
      [],
      { stdin: createStubStdin("tty", { isTTY: true }) },
    );

    await runTestCommand(
      defineCommand({
        name: "command",
        async run({ stdin }) {
          await expect(stdin.readText()).resolves.toBe("kept");
        },
      }),
      [],
      { stdin: createStubStdin("kept") },
    );
  });

  it("exits 2 for a terminal stdin and keeps 1 for a consumed re-read", async () => {
    const tty = await runTestCommand(
      defineCommand({
        name: "command",
        async run({ stdin }) {
          await stdin.readText();
        },
      }),
      [],
      { stdin: createStubStdin("", { isTTY: true }) },
    );
    expect(tty.exitCode).toBe(2);
    expect(tty.error).toMatchObject({ detail: { kind: "stdin", reason: "tty" } });
    expect(tty.error?.message).toContain("pipe or redirect input");
    expect(tty.events.some((event) => event.type === "usage")).toBe(false);

    const consumed = await runTestCommand(
      defineCommand({
        name: "command",
        async run({ stdin }) {
          await stdin.readText();
          await stdin.readText();
        },
      }),
      [],
      { stdin: createStubStdin("x") },
    );
    expect(consumed.exitCode).toBe(1);
    expect(consumed.error).toMatchObject({ detail: { kind: "stdin", reason: "consumed" } });
  });
});
