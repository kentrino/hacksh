import { describe, expect, it, vi } from "vite-plus/test";
import { z } from "zod";
import { defineCommand, HackshError, parseArgs, runCommand } from "./index.ts";

const printer = { print: () => undefined };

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

describe("unknown argument policy", () => {
  it.each([
    ["--typo", "--typo"],
    ["--typo=value", "--typo"],
    ["-x", "-x"],
    ["-xy", "-xy"],
    ["overflow", "overflow"],
  ])("rejects %s before schema transforms and the handler", async (token, arg) => {
    const transform = vi.fn((value: string) => value);
    const run = vi.fn(() => undefined);
    const command = defineCommand({
      name: "command",
      args: z.object({ positionals: z.tuple([z.string().transform(transform)]) }),
      run,
    });
    await expect(
      reported((onError) => runCommand(command, ["one", token], { printer, onError })),
    ).rejects.toMatchObject({
      detail: {
        kind: "validation",
        issues: [{ arg, message: "unexpected argument", reason: "unexpected-argument" }],
      },
    });
    expect(transform).not.toHaveBeenCalled();
    expect(run).not.toHaveBeenCalled();
  });

  it("rejects unknown input without a schema and preserves every offending token", async () => {
    const run = vi.fn(() => undefined);
    const command = defineCommand({ name: "command", run });
    const error = await reported((onError) =>
      runCommand(command, ["--typo", "value", "-x"], { printer, onError }),
    ).catch((error: unknown) => error);
    expect(error).toBeInstanceOf(HackshError);
    expect(error).toMatchObject({
      detail: {
        kind: "validation",
        issues: [
          { arg: "--typo", message: "unexpected argument" },
          { arg: "value", message: "unexpected argument" },
          { arg: "-x", message: "unexpected argument" },
        ],
      },
    });
    expect(run).not.toHaveBeenCalled();
  });

  it("keeps passthrough independent of the policy, including builtin spellings", async () => {
    for (const allowUnknownArgs of [undefined, false, true]) {
      const capture = vi.fn();
      const command = defineCommand({
        name: "command",
        allowUnknownArgs,
        run: ({ rawArgs }) => {
          capture(rawArgs);
        },
      });
      await runCommand(command, ["--", "--help", "--version", "a b", "--"], { printer });
      expect(capture).toHaveBeenCalledWith({
        argv: ["--", "--help", "--version", "a b", "--"],
        unknown: [],
        passthrough: ["--help", "--version", "a b", "--"],
      });
    }
  });

  it("allows unknown input in order without guessing which option takes a value", async () => {
    const capture = vi.fn();
    const command = defineCommand({
      name: "command",
      allowUnknownArgs: true,
      args: z.object({ positionals: z.tuple([z.string()]), known: z.boolean().default(false) }),
      run: ({ args, rawArgs }) => {
        capture({ args, rawArgs });
      },
    });
    await runCommand(command, ["--unknown", "first", "--known", "tail", "-x", "--", "last"], {
      printer,
    });
    expect(capture).toHaveBeenCalledWith({
      args: { positionals: ["first"], known: true },
      rawArgs: {
        argv: ["--unknown", "first", "--known", "tail", "-x", "--", "last"],
        unknown: ["--unknown", "tail", "-x"],
        passthrough: ["last"],
      },
    });
  });

  it("inherits through several levels and allows children to override without mutation", async () => {
    const leaf = defineCommand({
      name: "command",
      run: ({ rawArgs }) => {
        expect(rawArgs.unknown).toEqual(["--extra"]);
      },
    });
    const strict = defineCommand({ allowUnknownArgs: false, subCommands: { leaf } });
    const root = defineCommand({
      name: "command",
      allowUnknownArgs: true,
      subCommands: { middle: defineCommand({ subCommands: { leaf } }), strict },
    });
    await expect(runCommand(root, ["middle", "leaf", "--extra"], { printer })).resolves.toBe(0);
    await expect(
      reported((onError) => runCommand(root, ["strict", "leaf", "--extra"], { printer, onError })),
    ).rejects.toSatisfy(
      (err: unknown) => err instanceof HackshError && err.detail.kind === "validation",
    );
    await expect(
      reported((onError) => runCommand(leaf, ["--extra"], { printer, onError })),
    ).rejects.toSatisfy(
      (err: unknown) => err instanceof HackshError && err.detail.kind === "validation",
    );
    expect(leaf.allowUnknownArgs).toBeUndefined();
  });

  it("validates parents independently of a permissive child", async () => {
    const run = vi.fn(({ rawArgs }) => {
      expect(rawArgs.unknown).toEqual(["--typo"]);
    });
    const root = defineCommand({
      name: "command",
      subCommands: { child: defineCommand({ allowUnknownArgs: true, run }) },
    });
    await expect(
      reported((onError) => runCommand(root, ["--typo", "child"], { printer, onError })),
    ).rejects.toMatchObject({
      detail: {
        kind: "validation",
        issues: [{ arg: "--typo", message: "unexpected argument" }],
      },
    });
    expect(run).not.toHaveBeenCalled();
    await expect(runCommand(root, ["child", "--typo"], { printer })).resolves.toBe(0);
    expect(run).toHaveBeenCalledOnce();
  });

  it("gives routed help and root version precedence over unknown argument validation", async () => {
    const run = vi.fn(() => undefined);
    const command = defineCommand({
      name: "command",
      version: "1.0.0",
      subCommands: { child: defineCommand({ run }) },
    });
    for (const argv of [
      ["--typo", "--version"],
      ["--typo", "--help"],
      ["--typo", "child", "--other", "--help"],
    ]) {
      await expect(runCommand(command, argv, { printer })).resolves.toBe(0);
    }
    expect(run).not.toHaveBeenCalled();
  });

  it("applies the same policy to standalone parseArgs", async () => {
    const command = defineCommand({ args: z.object({ value: z.string().default("ok") }) });
    await expect(parseArgs(command, ["--typo"])).rejects.toSatisfy(
      (err: unknown) => err instanceof HackshError && err.detail.kind === "validation",
    );
    await expect(parseArgs({ ...command, allowUnknownArgs: true }, ["--typo"])).resolves.toEqual({
      args: { value: "ok" },
      rawArgs: { argv: ["--typo"], unknown: ["--typo"], passthrough: [] },
    });
    await expect(parseArgs(command, ["--", "--typo"])).resolves.toEqual({
      args: { value: "ok" },
      rawArgs: { argv: ["--", "--typo"], unknown: [], passthrough: ["--typo"] },
    });
  });

  it("keeps unknown tokens in order and passthrough separate in standalone parseArgs", async () => {
    const command = defineCommand({
      allowUnknownArgs: true,
      args: z.object({ positionals: z.tuple([z.string()]), known: z.boolean().default(false) }),
    });
    const argv = ["--unknown", "first", "--known", "tail", "-x", "--", "last"];
    const { args, rawArgs } = await parseArgs(command, argv);
    expect(args).toEqual({ positionals: ["first"], known: true });
    expect(rawArgs).toEqual({
      argv,
      unknown: ["--unknown", "tail", "-x"],
      passthrough: ["last"],
    });
    expect(rawArgs.argv).not.toBe(argv);
  });

  it("rejects invalid policy definitions", () => {
    // @ts-expect-error policy must be boolean, including for untyped consumers
    expect(() => defineCommand({ allowUnknownArgs: "true" })).toThrow(TypeError);
  });
});
