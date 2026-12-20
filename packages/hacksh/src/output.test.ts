import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { z } from "zod";
import { setUsageCommand } from "./errors.ts";
import { defineCommand, HackshError, runCommand, runMain } from "./index.ts";
import { createPrettyPrinter, type PrintEvent } from "./printer-api.ts";
import { selectOutputPrinter } from "./output-policy.ts";

afterEach(() => vi.restoreAllMocks());

describe("invocation output selection", () => {
  it("does not reserve output-format command arguments", async () => {
    const run = vi.fn(({ args }) => {
      expect(args).toEqual({ output: "file", json: true, logFormat: "compact" });
    });
    const command = defineCommand({
      name: "command",
      args: z.object({
        output: z.string(),
        json: z.boolean().default(false),
        logFormat: z.string(),
      }),
      run,
    });

    await expect(
      runCommand(command, ["--output", "file", "--json", "--log-format", "compact"]),
    ).resolves.toBe(0);
    expect(run).toHaveBeenCalledOnce();
  });

  it("writes every output call as its own event", async () => {
    const events: PrintEvent[] = [];
    const command = defineCommand({
      name: "command",
      run({ output }) {
        output.print("");
        output.println();
        output.json(null);
        output.json(null);
      },
    });

    await expect(
      runCommand(command, [], { printer: { print: (event) => void events.push(event) } }),
    ).resolves.toBe(0);
    expect(events).toEqual([
      { type: "output", kind: "text", text: "" },
      { type: "output", kind: "text", text: "\n" },
      { type: "output", kind: "json", data: null },
      { type: "output", kind: "json", data: null },
    ]);
  });

  it("rejects the invocation when writing output fails, after run completes", async () => {
    const broken = Object.assign(new Error("write EPIPE"), { code: "EPIPE" });
    const after = vi.fn();
    const command = defineCommand({
      name: "command",
      run({ output }) {
        output.println("first");
        after();
        return;
      },
    });

    await expect(
      runCommand(command, [], {
        env: {},
        stdout: {
          write: () => {
            throw broken;
          },
        },
      }),
    ).rejects.toBe(broken);
    expect(after).toHaveBeenCalledOnce();
  });

  it("writes text logs under CI for named and unnamed commands", async () => {
    const namedLines: string[] = [];
    await expect(
      runCommand(
        defineCommand({
          name: "my-cli",
          run({ logger }) {
            logger.info("hello");
          },
        }),
        [],
        {
          env: { CI: "1", MY_CLI_OUTPUT: "json" },
          stdout: { isTTY: false, write: () => undefined },
          stderr: { isTTY: false, write: (text) => void namedLines.push(text) },
        },
      ),
    ).resolves.toBe(0);
    expect(namedLines[0]).toContain("hello");
    expect(() => JSON.parse(namedLines[0]!)).toThrow();

    const unnamedLines: string[] = [];
    await expect(
      runCommand(
        defineCommand({
          name: "command",
          run({ logger }) {
            logger.info("hello");
          },
        }),
        [],
        {
          env: { CI: "1" },
          stdout: { isTTY: false, write: () => undefined },
          stderr: { isTTY: false, write: (text) => void unnamedLines.push(text) },
        },
      ),
    ).resolves.toBe(0);
    expect(unnamedLines[0]).toContain("hello");
    expect(() => JSON.parse(unnamedLines[0]!)).toThrow();
  });

  it("validates command and subcommand names on plain command objects passed to runCommand and runMain", async () => {
    const invalidRoot = { name: "badName", run: () => undefined };
    await expect(runCommand(invalidRoot, [])).rejects.toThrow(TypeError);
    const exit = vi.spyOn(process, "exit").mockImplementation((() => undefined) as never);
    const events: PrintEvent[] = [];
    await runMain(invalidRoot, {
      argv: [],
      printer: { print: (event) => void events.push(event) },
    });
    expect(events).toEqual([
      {
        type: "error",
        error: { kind: "unexpected", name: "TypeError", message: expect.any(String) },
      },
    ]);
    expect(exit).toHaveBeenCalledExactlyOnceWith(1);

    const invalidSubKey = {
      name: "tool",
      subCommands: { fooBar: { run: () => undefined } },
    };
    await expect(runCommand(invalidSubKey, ["fooBar"])).rejects.toThrow(TypeError);

    const invalidSubName = {
      name: "tool",
      subCommands: { foo: { name: "Bad Name", run: () => undefined } },
    };
    await expect(runCommand(invalidSubName, ["foo"])).rejects.toThrow(TypeError);
  });

  it("runs the same command through a custom printer and CI text output", async () => {
    const results: string[] = [];
    const run = vi.fn(({ logger }) => {
      logger.info("same {mode}", { mode: "code" });
      results.push("ran");
    });
    const command = defineCommand({ name: "command", run });
    const events: PrintEvent[] = [];
    await expect(
      runCommand(command, [], {
        printer: { print: (event) => void events.push(event) },
      }),
    ).resolves.toBe(0);

    const lines: string[] = [];
    await expect(
      runCommand(command, [], {
        env: { CI: "1" },
        stdout: { isTTY: false, write: () => undefined },
        stderr: { isTTY: true, write: (value) => void lines.push(value) },
      }),
    ).resolves.toBe(0);

    expect(run).toHaveBeenCalledTimes(2);
    expect(results).toEqual(["ran", "ran"]);
    expect(events[0]).toMatchObject({ type: "log", record: { message: "same code" } });
    expect(lines.join("")).toContain("same code");
    expect(lines.join("")).not.toContain('{"type":');
    expect(lines.join("")).not.toContain("\u001b[");
  });

  it("applies color, Unicode, and CI to text output", async () => {
    const command = defineCommand({
      name: "command",
      run({ logger }) {
        logger.success("done");
        return;
      },
    });
    const colored: string[] = [];
    const noColor: string[] = [];
    const ci: string[] = [];
    const ascii: string[] = [];

    const stdout = { isTTY: true, write: () => undefined };
    await runCommand(command, [], {
      env: {},
      stdout,
      stderr: { isTTY: true, write: (text) => void colored.push(text) },
    });
    await runCommand(command, [], {
      env: { NO_COLOR: "1" },
      stdout,
      stderr: { isTTY: true, write: (text) => void noColor.push(text) },
    });
    await runCommand(command, [], {
      env: { CI: "1" },
      stdout,
      stderr: { isTTY: true, write: (text) => void ci.push(text) },
    });
    await runCommand(command, [], {
      printer: createPrettyPrinter({
        color: false,
        symbols: "ascii",
        stdout,
        stderr: { write: (text) => void ascii.push(text) },
      }),
    });

    expect(colored[0]).toContain("\u001b[");
    expect(colored[0]).toContain("✔");
    expect(noColor).toEqual(["✔  [command] done\n"]);
    expect(ci).toEqual(["✔  [command] done\n"]);
    expect(ascii).toEqual(["+  [command] done\n"]);
  });

  it("renders help and validation errors as uncolored text under CI", async () => {
    const help: string[] = [];
    await expect(
      runCommand(defineCommand({ name: "tool", description: "Example" }), ["--help"], {
        env: { CI: "1" },
        stdout: { isTTY: true, write: (text) => void help.push(text) },
        stderr: { isTTY: true, write: () => undefined },
      }),
    ).resolves.toBe(0);
    const helpText = help.join("");
    expect(helpText).toContain("USAGE tool");
    expect(helpText).not.toContain("\u001b[");
    expect(helpText).not.toContain('{"type":');

    const stdout: string[] = [];
    const stderr: string[] = [];
    vi.spyOn(process, "exit").mockImplementation(((code?: number) => {
      throw new Error(`exit:${code}`);
    }) as never);
    const run = vi.fn(() => undefined);
    await expect(
      runMain(
        defineCommand({
          name: "tool",
          args: z.object({ count: z.coerce.number() }),
          run,
        }),
        {
          argv: ["--count", "invalid"],
          env: { CI: "1" },
          stdout: { isTTY: false, write: (value) => void stdout.push(value) },
          stderr: { isTTY: false, write: (value) => void stderr.push(value) },
        },
      ),
    ).rejects.toThrow("exit:2");

    const errorText = stderr.join("");
    expect(run).not.toHaveBeenCalled();
    expect(stdout).toEqual([]);
    expect(errorText).toContain("--count");
    expect(errorText).toContain("USAGE tool");
    expect(errorText).not.toContain("\u001b[");
    expect(errorText).not.toContain('{"type":');
  });

  it("writes raw JSON from output.json under CI and a non-TTY stdout", async () => {
    const stdout: string[] = [];
    await expect(
      runCommand(
        defineCommand({
          name: "command",
          run({ output }) {
            output.json({ ready: true, count: 2n });
          },
        }),
        [],
        {
          env: { CI: "1" },
          stdout: { isTTY: false, write: (text) => void stdout.push(text) },
          stderr: { isTTY: false, write: () => undefined },
        },
      ),
    ).resolves.toBe(0);
    expect(stdout.join("")).toBe('{\n  "ready": true,\n  "count": "2"\n}\n');
  });

  it("resolves terminal mode only once per invocation", async () => {
    const reads = new Map<PropertyKey, number>();
    const env = new Proxy<Record<string, string | undefined>>(
      {},
      {
        get(_target, key) {
          if (
            key === "CI" ||
            key === "NO_COLOR" ||
            (typeof key === "string" && key.startsWith("MY_CLI_LOG_"))
          ) {
            reads.set(key, (reads.get(key) ?? 0) + 1);
          }
          return;
        },
      },
    );

    await runCommand(defineCommand({ name: "my-cli", run: () => undefined }), [], {
      env,
      stdin: {
        isTTY: true,
        on: () => undefined,
        removeListener: () => undefined,
        resume: () => undefined,
        pause: () => undefined,
      },
      stdout: { isTTY: true, write: () => undefined },
      printer: { print: () => undefined },
    });

    expect(reads).toEqual(
      new Map<PropertyKey, number>([
        ["MY_CLI_LOG_LEVEL", 1],
        ["MY_CLI_LOG_FILE", 1],
        ["MY_CLI_LOG_DIR", 1],
        ["CI", 1],
        ["NO_COLOR", 1],
      ]),
    );
  });

  it("writes prompt erasure without a newline through the default writer", () => {
    const bytes: string[] = [];
    vi.spyOn(console, "error").mockImplementation((value) => {
      bytes.push(`${String(value)}\n`);
    });
    vi.spyOn(process.stderr, "write").mockImplementation(((chunk: string | Uint8Array) => {
      bytes.push(String(chunk));
      return true;
    }) as typeof process.stderr.write);
    const printer = selectOutputPrinter({ env: { NO_COLOR: "1" } });

    void printer.print({
      type: "prompt",
      prompt: { kind: "text", message: "Cancelled", status: "active", value: "partial" },
    });
    void printer.print({
      type: "prompt",
      prompt: { kind: "text", message: "Cancelled", status: "closed", value: "partial" },
    });

    const renderedPrompt =
      "?  Cancelled\n│  > partial \n│\n│  type to edit · Enter submit · Esc cancel\n" +
      "\u001b[3A\u001b[13G\u001b[?25h";
    expect(bytes.join("")).toBe(`${renderedPrompt}\u001b[?25l\u001b[1A\r\u001b[0J\u001b[?25h`);
  });

  it("does not insert blank rows while interleaving default-writer logs", () => {
    const bytes: string[] = [];
    vi.spyOn(console, "log").mockImplementation((value) => {
      bytes.push(`${String(value)}\n`);
    });
    vi.spyOn(console, "error").mockImplementation((value) => {
      bytes.push(`${String(value)}\n`);
    });
    vi.spyOn(process.stderr, "write").mockImplementation(((chunk: string | Uint8Array) => {
      bytes.push(String(chunk));
      return true;
    }) as typeof process.stderr.write);
    const printer = selectOutputPrinter({ env: { NO_COLOR: "1" } });
    const active: PrintEvent = {
      type: "prompt",
      prompt: { kind: "confirm", message: "Continue?", status: "active", value: false },
    };

    void printer.print(active);
    void printer.print({
      type: "log",
      record: {
        level: "info",
        kind: "message",
        category: [],
        message: "background update",
        rawMessage: "background update",
        properties: {},
        timestamp: 1,
      },
    });
    void printer.print({
      type: "prompt",
      prompt: { kind: "confirm", message: "Continue?", status: "closed", value: false },
    });

    const erase = "\u001b[1A\u001b[2K".repeat(4);
    const renderedPrompt =
      "?  Continue?\n│  ○ Yes   ● No\n│\n│  ←/→ switch · y/n choose · Enter confirm · Esc cancel\n";
    expect(bytes.join("")).toBe(
      `${renderedPrompt}${erase}●  background update\n${renderedPrompt}${erase}`,
    );
  });
});

describe("output.json error serialization", () => {
  it("preserves HackshError summaries inside class instances and toJSON results without leaking command schemas", async () => {
    class Box {
      constructor(readonly error: Error) {}
    }

    const secretCommand = defineCommand({
      name: "secret-cmd",
      args: z.object({
        token: z.string().default("s3cret-default").meta({ secret: true }),
      }),
      run: () => 0,
    });
    const exitError = new HackshError("bye", { kind: "exit", exitCode: 3 });
    const validationError = setUsageCommand(
      new HackshError("Invalid args", {
        kind: "validation",
        reason: "invalid-arguments",
        issues: [
          {
            arg: "--token",
            message: "Required",
            reason: "missing-value",
            option: "token",
            zod: { code: "custom", message: "Required", path: ["token"] },
          },
        ],
      }),
      secretCommand,
    );

    const stdout: string[] = [];
    const command = defineCommand({
      name: "command",
      run({ output }) {
        output.json({
          boxedExit: new Box(exitError),
          boxedValidation: new Box(validationError),
          fromToJson: {
            toJSON() {
              return { err: exitError };
            },
          },
        });
      },
    });

    await expect(
      runCommand(command, [], {
        env: { NO_COLOR: "1" },
        stdout: { isTTY: false, write: (chunk) => void stdout.push(chunk) },
        stderr: { isTTY: false, write: () => undefined },
      }),
    ).resolves.toBe(0);

    const raw = stdout.join("");
    expect(raw).not.toContain("s3cret-default");
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    expect(parsed).toMatchObject({
      boxedExit: { error: { kind: "exit", name: "HackshError", message: "bye", exitCode: 3 } },
      boxedValidation: {
        error: {
          kind: "validation",
          name: "HackshError",
          reason: "invalid-arguments",
          issues: [
            { arg: "--token", message: "Required", reason: "missing-value", option: "token" },
          ],
        },
      },
      fromToJson: { err: { kind: "exit", name: "HackshError", message: "bye", exitCode: 3 } },
    });
    const validationSummary = (parsed.boxedValidation as { error: Record<string, unknown> }).error;
    expect(validationSummary.properties).toBeUndefined();
    expect((validationSummary.issues as Record<string, unknown>[])[0]?.zod).toBeUndefined();
  });

  it("handles unreadable array elements and throwing Map iterators without throwing in run", async () => {
    const stdout: string[] = [];
    const command = defineCommand({
      name: "command",
      run({ output }) {
        const arrayWithThrowingGetter: unknown[] = [];
        Object.defineProperty(arrayWithThrowingGetter, 0, {
          enumerable: true,
          get() {
            throw new Error("boom");
          },
        });
        const throwingMap = new Map<unknown, unknown>();
        throwingMap[Symbol.iterator] = () => {
          throw new Error("boom");
        };
        output.json({ arrayWithThrowingGetter, throwingMap });
      },
    });

    await expect(
      runCommand(command, [], {
        env: { NO_COLOR: "1" },
        stdout: { isTTY: false, write: (chunk) => void stdout.push(chunk) },
        stderr: { isTTY: false, write: () => undefined },
      }),
    ).resolves.toBe(0);

    expect(JSON.parse(stdout.join(""))).toEqual({
      arrayWithThrowingGetter: ["[Unserializable]"],
      throwingMap: "[Unserializable]",
    });
  });

  it("summarizes HackshError in createPrettyPrinter from hacksh/printer and preserves raw Error for custom printers", async () => {
    const exitError = new HackshError("stop", { kind: "exit", exitCode: 7 });
    const stdout: string[] = [];
    const pretty = createPrettyPrinter({
      color: false,
      stdout: { write: (chunk) => void stdout.push(chunk) },
      stderr: { write: () => undefined },
    });
    await pretty.print({ type: "output", kind: "json", data: exitError });
    expect(JSON.parse(stdout.join(""))).toMatchObject({
      kind: "exit",
      name: "HackshError",
      message: "stop",
      exitCode: 7,
    });

    const events: PrintEvent[] = [];
    const command = defineCommand({
      name: "command",
      run({ output }) {
        output.json(exitError);
      },
    });
    await expect(
      runCommand(command, [], {
        printer: { print: (event) => void events.push(event) },
      }),
    ).resolves.toBe(0);
    expect(events).toEqual([{ type: "output", kind: "json", data: exitError }]);
  });
});
