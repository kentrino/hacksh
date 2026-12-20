import { Writable } from "node:stream";
import { describe, expect, expectTypeOf, it, vi } from "vite-plus/test";
import { z } from "zod";
import {
  defineCommand,
  defineCommandWith,
  definePipeCommand,
  definePipeCommandWith,
  describeCommandTree,
  HackshError,
  pipe,
  runCommand,
  type CommandDef,
  type ErrorDetailOf,
  type ExecResult,
  type NamedCommandDef,
  type PipeCommandContext,
  type RootCommandDef,
} from "./index.ts";
import type { BaseCommandContext } from "./command.ts";
import { readPipeContract } from "./pipe.ts";
import type { TerminalInput, TerminalOutput } from "@hacksh/plain-printer";
import type { EmptyArgs } from "@hacksh/schema";
import { createStubExec, runTestCommand } from "./testing.ts";

const HookInput = z.object({ tool: z.string() });
const HookResponse = z.object({
  decision: z.enum(["allow", "block"]),
  reason: z.string().optional(),
});
const Package = z.object({ name: z.string(), version: z.string() });

function capturedStdout(): TerminalOutput & { written: string[] } {
  const written: string[] = [];
  return {
    isTTY: false,
    written,
    write(text: string) {
      written.push(text);
    },
  };
}

/** A stdin that fails the test when the command touches it. */
function untouchableStdin(): TerminalInput & { touched: boolean } {
  const stream = {
    isTTY: false,
    touched: false,
    resume() {
      stream.touched = true;
    },
    pause() {
      stream.touched = true;
    },
    on() {
      stream.touched = true;
    },
    removeListener() {},
  };
  return stream;
}

function pipeError(error: unknown): HackshError & { detail: ErrorDetailOf<"pipe"> } {
  expect(error).toBeInstanceOf(HackshError);
  expect((error as HackshError).detail.kind).toBe("pipe");
  return error as HackshError & { detail: ErrorDetailOf<"pipe"> };
}

describe("definePipeCommand", () => {
  it("returns a command without input or output whose run cannot be called directly", () => {
    const input = pipe.json(HookInput);
    const output = pipe.jsonLines(Package);
    const command = definePipeCommand({ name: "tool", input, output, run() {} });
    expect("input" in command).toBe(false);
    expect("output" in command).toBe(false);
    expect(() => command.run?.({} as never)).toThrow(
      new TypeError("Pipe commands must run through runCommand, runMain, or runTestCommand"),
    );
    expect(readPipeContract(command)).toEqual({ input, output });
    expect(readPipeContract(defineCommand({ name: "plain", run() {} }))).toBeUndefined();
  });

  it("validates the definition like defineCommand and rejects foreign descriptors", () => {
    expect(() => definePipeCommand({ name: "Bad", run() {} })).toThrow(TypeError);
    expect(() =>
      definePipeCommand({
        name: "tool",
        input: { framing: "json", schema: HookInput } as never,
        run() {},
      }),
    ).toThrow(TypeError);
  });

  it("does not apply argument schema checks to input and output schemas", () => {
    const Input = z.object({ help: z.boolean(), positionals: z.array(z.string()) });
    expect(() =>
      definePipeCommand({
        name: "tool",
        input: pipe.json(Input),
        output: pipe.json(Input),
        run() {},
      }),
    ).not.toThrow();
  });

  it("types input and emit from the declared ends", () => {
    definePipeCommand({
      name: "both",
      input: pipe.json(HookInput),
      output: pipe.json(HookResponse, { empty: true }),
      args: z.object({ strict: z.boolean().optional() }),
      run(context) {
        expectTypeOf(context.input).toEqualTypeOf<{ tool: string }>();
        expectTypeOf(context.emit).toEqualTypeOf<
          (value: { decision: "allow" | "block"; reason?: string | undefined }) => Promise<void>
        >();
        expectTypeOf(context.args).toEqualTypeOf<{ strict?: boolean | undefined }>();
        expectTypeOf(context).not.toHaveProperty("output");
        expectTypeOf(context).not.toHaveProperty("stdin");
        expectTypeOf(context).not.toHaveProperty("prompt");
        expectTypeOf(context).not.toHaveProperty("showUsage");
      },
    });
    const Coerced = z.object({ count: z.string().transform((value) => Number(value)) });
    definePipeCommand({
      name: "lines",
      input: pipe.jsonLines(Coerced),
      output: pipe.jsonLines(Coerced),
      run(context) {
        expectTypeOf(context.input).toEqualTypeOf<AsyncIterable<{ count: number }>>();
        expectTypeOf(context.emit).parameter(0).toEqualTypeOf<{ count: string }>();
      },
    });
    definePipeCommand({
      name: "neither",
      run(context) {
        expectTypeOf(context).not.toHaveProperty("input");
        expectTypeOf(context).not.toHaveProperty("emit");
        expectTypeOf(context).toEqualTypeOf<
          PipeCommandContext<EmptyArgs, unknown, unknown, undefined, undefined>
        >();
        expectTypeOf(context).toMatchTypeOf<BaseCommandContext<EmptyArgs>>();
      },
    });
    definePipeCommand({
      name: "sink",
      input: pipe.jsonLines(Package),
      run(context) {
        expectTypeOf(context).not.toHaveProperty("emit");
        // @ts-expect-error emit exists only when output is declared
        void context.emit;
      },
    });
  });

  it("returns command types that fit roots, subcommands, and invocation data", () => {
    const guard = definePipeCommand({
      name: "guard",
      input: pipe.json(HookInput),
      run() {},
    });
    expectTypeOf(guard).toMatchTypeOf<NamedCommandDef<EmptyArgs>>();
    const root: RootCommandDef = guard;
    void root;
    const unnamed = definePipeCommand({ run() {} });
    expectTypeOf(unnamed).toMatchTypeOf<CommandDef>();
    expectTypeOf(unnamed).not.toMatchTypeOf<NamedCommandDef>();

    const withData = definePipeCommandWith<{ token: string }>()({
      name: "with-data",
      output: pipe.jsonLines(Package),
      run({ data }) {
        expectTypeOf(data).toEqualTypeOf<{ token: string }>();
      },
    });
    const cli = defineCommandWith<{ token: string }>()({
      name: "agent-tools",
      subCommands: { "with-data": withData },
    });
    expect(describeCommandTree(cli).commands.map(({ name }) => name)).toEqual(["with-data"]);

    const RootArgs = z.object({ verbose: z.boolean().optional() });
    const rooted = definePipeCommand({
      rootArgs: RootArgs,
      run({ rootArgs }) {
        expectTypeOf(rootArgs).toEqualTypeOf<{ verbose?: boolean | undefined }>();
      },
    });
    expectTypeOf(rooted.rootArgs).toEqualTypeOf(
      defineCommand({ rootArgs: RootArgs, run() {} }).rootArgs,
    );
    // @ts-expect-error a command with rootArgs is not a root
    const notRoot: RootCommandDef = { ...rooted, name: "x" };
    void notRoot;
  });
});

describe("pipe command execution", () => {
  it("runs a json hook end to end and records the emitted value", async () => {
    const seen: unknown[] = [];
    const guard = definePipeCommand({
      name: "guard",
      input: pipe.json(HookInput),
      output: pipe.json(HookResponse, { empty: true }),
      async run({ input, emit, logger }) {
        seen.push(input);
        if (input.tool === "read") return 0;
        logger.warn("blocked");
        await emit({ decision: "block" });
        return 2;
      },
    });
    const stdout = capturedStdout();
    const blocked = await runTestCommand(guard, [], {
      stdin: JSON.stringify({ tool: "rm" }),
      stdout,
    });
    expect(blocked.exitCode).toBe(2);
    expect(blocked.records).toEqual([{ decision: "block" }]);
    expect(stdout.written).toEqual(['{"decision":"block"}\n']);
    expect(blocked.events.some((event) => event.type === "log")).toBe(true);

    const allowed = await runTestCommand(guard, [], { stdin: JSON.stringify({ tool: "read" }) });
    expect(allowed).toMatchObject({ exitCode: 0, records: [] });
    expect(seen).toEqual([{ tool: "rm" }, { tool: "read" }]);
  });

  it("gives a command with neither end only the shared context and leaves stdin alone", async () => {
    const stdin = untouchableStdin();
    let keys: string[] = [];
    const command = definePipeCommand({
      name: "plain",
      run(context) {
        keys = ["input", "emit", "output", "stdin", "prompt", "showUsage"].filter(
          (key) => key in context,
        );
      },
    });
    const result = await runTestCommand(command, [], { stdin });
    expect(result.exitCode).toBe(0);
    expect(keys).toEqual([]);
    expect(stdin.touched).toBe(false);
    expect("records" in result).toBe(false);
  });

  it("does not read stdin for output-only commands", async () => {
    const stdin = untouchableStdin();
    const list = definePipeCommand({
      name: "list",
      output: pipe.jsonLines(Package),
      async run({ emit }) {
        await emit({ name: "a", version: "1.0.0" });
        await emit({ name: "b", version: "2.0.0" });
      },
    });
    const stdout = capturedStdout();
    const result = await runTestCommand(list, [], { stdin, stdout });
    expect(result).toMatchObject({
      exitCode: 0,
      records: [
        { name: "a", version: "1.0.0" },
        { name: "b", version: "2.0.0" },
      ],
    });
    expect(stdout.written).toEqual([
      '{"name":"a","version":"1.0.0"}\n',
      '{"name":"b","version":"2.0.0"}\n',
    ]);
    expect(stdin.touched).toBe(false);
  });

  it("does not read stdin for --help", async () => {
    const stdin = untouchableStdin();
    const command = definePipeCommand({ name: "hook", input: pipe.json(HookInput), run() {} });
    const result = await runTestCommand(command, ["--help"], { stdin });
    expect(result.exitCode).toBe(0);
    expect(stdin.touched).toBe(false);
  });

  it("passes json lines as an async iterable to an input-only command", async () => {
    const names: string[] = [];
    const publish = definePipeCommand({
      name: "publish",
      input: pipe.jsonLines(Package),
      async run({ input }) {
        for await (const pkg of input) names.push(pkg.name);
      },
    });
    const result = await runTestCommand(publish, [], {
      stdin: '{"name":"a","version":"1"}\n\n{"name":"b","version":"2"}\n',
    });
    expect(result.exitCode).toBe(0);
    expect(names).toEqual(["a", "b"]);
    expect("records" in result).toBe(false);
  });

  it("filters json lines to json lines", async () => {
    const onlyA = definePipeCommand({
      name: "only-a",
      input: pipe.jsonLines(Package),
      output: pipe.jsonLines(z.object({ name: z.string() })),
      async run({ input, emit }) {
        for await (const pkg of input) {
          if (pkg.name.startsWith("a")) await emit({ name: pkg.name });
        }
      },
    });
    const result = await runTestCommand(onlyA, [], {
      stdin:
        '{"name":"ab","version":"1"}\n{"name":"b","version":"2"}\n{"name":"ac","version":"3"}\n',
    });
    expect(result.records).toEqual([{ name: "ab" }, { name: "ac" }]);
  });

  it("reports invalid json input before run", async () => {
    let called = false;
    const command = definePipeCommand({
      name: "hook",
      input: pipe.json(HookInput),
      run() {
        called = true;
      },
    });
    const result = await runTestCommand(command, [], { stdin: '{"tool":1}' });
    expect(result.exitCode).toBe(1);
    expect(result.error).toBeInstanceOf(HackshError);
    expect(result.error?.detail).toMatchObject({ kind: "stdin", reason: "invalid-value" });
    expect(called).toBe(false);
  });

  it("reports the failing line of json lines input", async () => {
    const command = definePipeCommand({
      name: "sink",
      input: pipe.jsonLines(Package),
      async run({ input }) {
        for await (const _ of input) void _;
      },
    });
    const result = await runTestCommand(command, [], {
      stdin: '{"name":"a","version":"1"}\n{"name":2}\n',
    });
    expect(result.error).toBeInstanceOf(HackshError);
    expect(result.error?.detail).toMatchObject({ kind: "stdin", reason: "invalid-value", line: 2 });
  });

  it("reports the handler's validation error and returns only delivered records", async () => {
    let caught: unknown;
    const command = definePipeCommand({
      name: "list",
      output: pipe.jsonLines(Package),
      async run({ emit }) {
        await emit({ name: "ok", version: "1" });
        try {
          await emit({ name: 1 } as never);
        } catch (error) {
          caught = error;
          throw error;
        }
      },
    });
    const result = await runTestCommand(command, []);
    expect(result.exitCode).toBe(1);
    expect(result.error).toBe(caught);
    expect(pipeError(caught).detail.reason).toBe("invalid-value");
    expect(result.records).toEqual([{ name: "ok", version: "1" }]);
  });

  it("refuses exec with inherited stdout but allows inherited stderr", async () => {
    const exec = createStubExec(() => ({ stdout: "out" }));
    const results: ExecResult[] = [];
    const command = definePipeCommand({
      name: "emit",
      output: pipe.json(HookResponse, { empty: true }),
      async run({ exec }) {
        results.push(await exec("tool", [], { stdout: "inherit", reject: false }));
        results.push(await exec("tool", [], { stderr: "inherit", reject: false }));
      },
    });
    const result = await runTestCommand(command, [], { exec });
    expect(result.exitCode).toBe(0);
    expect(results.map((item) => item.status)).toEqual(["failed", "succeeded"]);
    expect(results[0]).toMatchObject({ reason: "overlapping" });
    expect(exec.calls).toHaveLength(2);
  });

  it("refuses the real exec with inherited stdout before starting the child", async () => {
    let result: ExecResult | undefined;
    const command = definePipeCommand({
      name: "emit",
      output: pipe.jsonLines(Package),
      async run({ exec }) {
        result = await exec("hacksh-command-that-does-not-exist", [], {
          stdout: "inherit",
          reject: false,
        });
      },
    });
    const exitCode = await runCommand(command, [], {
      stdin: untouchableStdin(),
      stdout: capturedStdout(),
      stderr: capturedStdout(),
      env: {},
    });
    expect(exitCode).toBe(0);
    expect(result).toMatchObject({ status: "failed", reason: "overlapping" });
  });

  it("allows inherited stdout for pipe commands without declared output", async () => {
    const exec = createStubExec(() => ({}));
    const command = definePipeCommand({
      name: "sink",
      async run({ exec }) {
        await exec("tool", [], { stdout: "inherit" });
      },
    });
    expect((await runTestCommand(command, [], { exec })).exitCode).toBe(0);
  });

  it("does not pass a parent's contract to its children and leaves records unset for plain commands", async () => {
    const parent = definePipeCommand({
      name: "parent",
      output: pipe.json(HookResponse),
      subCommands: {
        child: defineCommand({
          run({ output }) {
            output.println("plain");
          },
        }),
      },
      run() {},
    });
    const result = await runTestCommand(parent, ["child"]);
    expect(result.exitCode).toBe(0);
    expect("records" in result).toBe(false);
  });

  it("runs pipe subcommands of a defineCommand root", async () => {
    const guard = definePipeCommand({
      name: "guard",
      input: pipe.json(HookInput),
      output: pipe.json(HookResponse),
      async run({ input, emit }) {
        await emit({ decision: input.tool === "rm" ? "block" : "allow" });
      },
    });
    const cli = defineCommand({ name: "agent-tools", subCommands: { guard } });
    const result = await runTestCommand(cli, ["guard"], { stdin: '{"tool":"rm"}' });
    expect(result).toMatchObject({ exitCode: 0, records: [{ decision: "block" }] });
  });

  it("preserves the pipe contract, transforms, validation, exit codes, and direct-run guard across shallow copies", async () => {
    const Input = z.object({ tool: z.string().transform((value) => value.trim().toUpperCase()) });
    const Output = z.object({
      decision: z.enum(["allow", "block"]),
      tool: z.string().transform((value) => value.toLowerCase()),
    });
    const original = definePipeCommand({
      name: "guard",
      input: pipe.json(Input),
      output: pipe.json(Output),
      async run({ input, emit }) {
        if (input.tool === "BAD-OUT") {
          await emit({ decision: "invalid" as never, tool: input.tool });
          return 0;
        }
        await emit({ decision: input.tool === "RM" ? "block" : "allow", tool: input.tool });
        return input.tool === "RM" ? 2 : 0;
      },
    });
    const copy = { ...original, name: "guard-copy" };

    expect(readPipeContract(copy)).toEqual(readPipeContract(original));
    expect(() => copy.run?.({} as never)).toThrow(
      new TypeError("Pipe commands must run through runCommand, runMain, or runTestCommand"),
    );

    const origOk = await runTestCommand(original, [], { stdin: '{"tool":" rm "}' });
    const copyOk = await runTestCommand(copy, [], { stdin: '{"tool":" rm "}' });
    expect(copyOk.exitCode).toBe(origOk.exitCode);
    expect(copyOk.exitCode).toBe(2);
    expect(copyOk.records).toEqual(origOk.records);
    expect(copyOk.records).toEqual([{ decision: "block", tool: "rm" }]);

    const origBadIn = await runTestCommand(original, [], {
      stdin: '{"tool":123}',
      exitCodes: { stdin: 4 },
    });
    const copyBadIn = await runTestCommand(copy, [], {
      stdin: '{"tool":123}',
      exitCodes: { stdin: 4 },
    });
    expect(copyBadIn.exitCode).toBe(origBadIn.exitCode);
    expect(copyBadIn.exitCode).toBe(4);
    expect(copyBadIn.error?.detail).toEqual(origBadIn.error?.detail);

    const origBadOut = await runTestCommand(original, [], {
      stdin: '{"tool":"bad-out"}',
      exitCodes: { pipe: 5 },
    });
    const copyBadOut = await runTestCommand(copy, [], {
      stdin: '{"tool":"bad-out"}',
      exitCodes: { pipe: 5 },
    });
    expect(copyBadOut.exitCode).toBe(origBadOut.exitCode);
    expect(copyBadOut.exitCode).toBe(5);
    expect(copyBadOut.error?.detail).toEqual(origBadOut.error?.detail);
  });

  it("rejects replaced run on a copied pipe command before invoking either handler or reading stdin", async () => {
    const originalRun = vi.fn();
    const replacementRun = vi.fn();
    const onError = vi.fn();
    const stdin = untouchableStdin();
    const original = definePipeCommand({
      name: "guard",
      input: pipe.json(HookInput),
      output: pipe.json(HookResponse),
      run: originalRun,
    });
    const replaced = { ...original, run: replacementRun };

    await expect(runTestCommand(replaced, [], { stdin, onError })).rejects.toThrow(
      /definePipeCommand/,
    );
    await expect(runTestCommand(replaced, [], { stdin, onError })).rejects.toThrow(TypeError);
    expect(originalRun).not.toHaveBeenCalled();
    expect(replacementRun).not.toHaveBeenCalled();
    expect(onError).not.toHaveBeenCalled();
    expect(stdin.touched).toBe(false);

    const cli = defineCommand({ name: "cli", subCommands: { guard: replaced } });
    await expect(runTestCommand(cli, ["guard"], { stdin })).rejects.toThrow(TypeError);
    expect(originalRun).not.toHaveBeenCalled();
    expect(replacementRun).not.toHaveBeenCalled();

    const otherRun = vi.fn();
    const other = definePipeCommand({
      name: "other",
      input: pipe.json(HookInput),
      output: pipe.json(HookResponse),
      run: otherRun,
    });
    const swapped = { ...original, run: Reflect.get(other, "run") as typeof original.run };
    await expect(runTestCommand(swapped, [], { stdin, onError })).rejects.toThrow(TypeError);
    expect(originalRun).not.toHaveBeenCalled();
    expect(otherRun).not.toHaveBeenCalled();
    expect(onError).not.toHaveBeenCalled();
    expect(stdin.touched).toBe(false);

    const cleared = { ...original, run: undefined };
    await expect(runTestCommand(cleared, [], { stdin, onError })).rejects.toThrow(TypeError);
    expect(originalRun).not.toHaveBeenCalled();
    expect(stdin.touched).toBe(false);
  });

  it("hides internal pipe metadata from JSON.stringify, Object.keys, and describeCommandTree while keeping plain commands working", async () => {
    const command = definePipeCommand({
      name: "guard",
      description: "Check tool calls",
      input: pipe.json(HookInput),
      output: pipe.json(HookResponse),
      run() {},
    });
    const copy = { ...command };

    expect(Object.keys(command)).toEqual(["name", "description", "run"]);
    expect(Object.keys(copy)).toEqual(["name", "description", "run"]);
    expect(JSON.parse(JSON.stringify(command))).toEqual({
      name: "guard",
      description: "Check tool calls",
    });
    expect(JSON.parse(JSON.stringify(copy))).toEqual({
      name: "guard",
      description: "Check tool calls",
    });

    const plain = defineCommand({
      name: "guard",
      description: "Check tool calls",
      run() {},
    });
    const pipeTree = describeCommandTree(command);
    const copyTree = describeCommandTree(copy);
    const plainTree = describeCommandTree(plain);
    expect(pipeTree).toEqual(plainTree);
    expect(copyTree).toEqual(plainTree);
    expect(Object.getOwnPropertySymbols(pipeTree)).toEqual([]);
    expect(Object.getOwnPropertySymbols(copyTree)).toEqual([]);

    const ran = vi.fn();
    const replacedPlain = { ...plain, run: ran };
    const result = await runTestCommand(replacedPlain, []);
    expect(result.exitCode).toBe(0);
    expect(ran).toHaveBeenCalledOnce();
  });
});

function brokenPipeError(): Error {
  return Object.assign(new Error("write EPIPE"), { code: "EPIPE" });
}

/** A stream whose every write fails with `error`. */
function failingStdout(error: () => Error): Writable {
  return new Writable({
    write(_chunk, _encoding, callback) {
      callback(error());
    },
  });
}

/** Emit until an emit rejects, then emit `extra` more times; returns every rejection. */
async function emitUntilRejected(
  emit: (value: z.input<typeof Package>) => Promise<void>,
  extra = 2,
): Promise<{ delivered: number; rejections: unknown[] }> {
  const rejections: unknown[] = [];
  let delivered = 0;
  for (let index = 0; rejections.length <= extra && index < 100; index += 1) {
    try {
      await emit({ name: `p${index}`, version: "1" });
      if (rejections.length === 0) delivered += 1;
    } catch (error) {
      rejections.push(error);
    }
  }
  return { delivered, rejections };
}

describe("pipe output streams", () => {
  it("ends jsonLines output with 0 and no report when the downstream reader goes away", async () => {
    const stdout = failingStdout(brokenPipeError);
    let observed: { aborted: boolean; reason: unknown } | undefined;
    let outcome: Awaited<ReturnType<typeof emitUntilRejected>> | undefined;
    const command = definePipeCommand({
      name: "list",
      output: pipe.jsonLines(Package),
      async run({ emit, signal }) {
        outcome = await emitUntilRejected(emit);
        observed = { aborted: signal.aborted, reason: signal.reason };
        throw outcome.rejections[0];
      },
    });
    const onError = vi.fn();
    const result = await runTestCommand(command, [], { stdout, onError });
    expect(result.exitCode).toBe(0);
    expect(result.error).toBeUndefined();
    expect(result.events.filter((event) => event.type === "error")).toEqual([]);
    expect(onError).not.toHaveBeenCalled();
    expect(outcome!.rejections).toHaveLength(3);
    for (const rejection of outcome!.rejections) {
      expect(pipeError(rejection).detail.reason).toBe("disconnected");
    }
    expect(observed!.aborted).toBe(true);
    expect(pipeError(observed!.reason).detail.reason).toBe("disconnected");
    expect(result.records).toHaveLength(outcome!.delivered);
  });

  it("fails undelivered json output even when run catches the disconnection", async () => {
    const onError = vi.fn();
    for (const exitCodes of [undefined, { pipe: 3 }]) {
      const command = definePipeCommand({
        name: "guard",
        output: pipe.json(HookResponse),
        async run({ emit }) {
          try {
            await emit({ decision: "allow" });
          } catch {}
          return 0;
        },
      });
      const result = await runTestCommand(command, [], {
        stdout: failingStdout(brokenPipeError),
        onError,
        ...(exitCodes === undefined ? {} : { exitCodes }),
      });
      expect(result.exitCode).toBe(exitCodes?.pipe ?? 1);
      expect(pipeError(result.error).detail.reason).toBe("disconnected");
      expect(result.events.filter((event) => event.type === "error")).toEqual([]);
    }
    expect(onError).not.toHaveBeenCalled();
  });

  it("does not replace an error unrelated to the disconnection", async () => {
    const command = definePipeCommand({
      name: "list",
      output: pipe.jsonLines(Package),
      async run({ emit }) {
        await emitUntilRejected(emit, 0);
        throw new HackshError("downstream gone");
      },
    });
    const result = await runTestCommand(command, [], { stdout: failingStdout(brokenPipeError) });
    expect(result.exitCode).toBe(1);
    expect(result.error?.message).toBe("downstream gone");
    expect(result.events.some((event) => event.type === "error")).toBe(true);

    const onError = vi.fn();
    const withOnError = await runTestCommand(command, [], {
      stdout: failingStdout(brokenPipeError),
      onError,
    });
    expect(withOnError.exitCode).toBe(1);
    expect(withOnError.error?.message).toBe("downstream gone");
    expect(onError).toHaveBeenCalledExactlyOnceWith(withOnError.error);
  });

  it("reports other stream errors as write-error", async () => {
    const cause = new Error("disk full");
    const command = definePipeCommand({
      name: "list",
      output: pipe.jsonLines(Package),
      async run({ emit }) {
        throw (await emitUntilRejected(emit, 0)).rejections[0];
      },
    });
    const result = await runTestCommand(command, [], { stdout: failingStdout(() => cause) });
    expect(result.exitCode).toBe(1);
    const error = pipeError(result.error);
    expect(error.detail.reason).toBe("write-error");
    expect(error.cause).toBe(cause);
    expect(result.events.some((event) => event.type === "error")).toBe(true);
  });

  it.each([true, false])(
    "keeps the abort path when the invocation signal aborts (before emitting: %s)",
    async (abortFirst) => {
      const controller = new AbortController();
      const reason = new Error("stop");
      const command = definePipeCommand({
        name: "list",
        output: pipe.jsonLines(Package),
        async run({ emit }) {
          if (abortFirst) controller.abort(reason);
          const { rejections } = await emitUntilRejected(emit, 0);
          controller.abort(reason);
          throw rejections[0];
        },
      });
      await expect(
        runTestCommand(command, [], {
          stdout: failingStdout(brokenPipeError),
          signal: controller.signal,
        }),
      ).rejects.toBe(reason);
    },
  );
});
