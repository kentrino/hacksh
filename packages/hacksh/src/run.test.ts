import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, expectTypeOf, it, vi } from "vite-plus/test";
import { z } from "zod";
import { reportCommandError } from "./command-error.ts";
import { getUsageCommand, setUsageCommand } from "./errors.ts";
import {
  defineCommand,
  defineCommandWith,
  describeCommandTree,
  parseArgs,
  renderUsage,
  summarizeUsage,
  runCommand,
  runMain,
  HackshError,
  explainCommand,
  type ExitCodeCategory,
  type ExitCodeOverrides,
  type CommandDef,
  type NamedCommandDef,
} from "./index.ts";
import type { RootCommandDef } from "./command.ts";
import type { EmptyArgs } from "@hacksh/schema";
import { runTestCommand } from "./testing.ts";
import type { PrintEvent, Printer } from "./printer-api.ts";

const initialExitCode = process.exitCode;
afterEach(() => {
  vi.restoreAllMocks();
  process.exitCode = initialExitCode;
});

describe("command routing", () => {
  it("routes hidden commands normally", async () => {
    const hiddenRun = vi.fn(() => 7);
    const root = defineCommand({
      name: "command",
      subCommands: {
        internal: defineCommand({ hidden: true, run: hiddenRun }),
      },
    });

    await expect(runCommand(root, ["internal"])).resolves.toBe(7);
    expect(hiddenRun).toHaveBeenCalledOnce();
  });

  it("validates the parent prefix, skips option values, and runs only the child", async () => {
    const parentRun = vi.fn();
    const childRun = vi.fn();
    const child = defineCommand({
      args: z.object({ name: z.string() }),
      run: childRun,
    });
    const root = defineCommand({
      name: "git-worktree",
      args: z.object({ repo: z.string().meta({ alias: "R" }) }),
      subCommands: { new: child },
      run: parentRun,
    });

    for (const argv of [
      ["--repo", "x", "new", "--name", "foo"],
      ["-R", "x", "new", "--name", "bar"],
      ["-Rx", "new", "--name", "baz"],
    ]) {
      await expect(runCommand(root, argv)).resolves.toBe(0);
    }
    for (const [index, name] of ["foo", "bar", "baz"].entries()) {
      expect(childRun).toHaveBeenNthCalledWith(
        index + 1,
        expect.objectContaining({
          args: { name },
          rawArgs: expect.objectContaining({ argv: ["--name", name] }),
        }),
      );
    }
    expect(parentRun).not.toHaveBeenCalled();
    expect(childRun).toHaveBeenCalledTimes(3);
  });

  it("runs the parent only when no subcommand is selected", async () => {
    const parentRun = vi.fn();
    const childRun = vi.fn();
    const root = defineCommand({
      name: "command",
      subCommands: { child: defineCommand({ run: childRun }) },
      run: parentRun,
    });
    await expect(runCommand(root, [])).resolves.toBe(0);
    expect(parentRun).toHaveBeenCalledOnce();
    expect(childRun).not.toHaveBeenCalled();
    await expect(runCommand(root, ["child"])).resolves.toBe(0);
    expect(parentRun).toHaveBeenCalledOnce();
    expect(childRun).toHaveBeenCalledOnce();
  });

  it("reports unknown and missing commands as usage errors and resolves to 2", async () => {
    const child = defineCommand({});
    const root = defineCommand({ name: "root", subCommands: { child } });
    const events: PrintEvent[] = [];
    const printer: Printer = { print: (event) => void events.push(event) };
    await expect(runCommand(root, ["unknown"], { printer })).resolves.toBe(2);
    expect(events).toEqual([
      {
        type: "error",
        error: expect.objectContaining({ message: "Unknown command `unknown`" }),
      },
      expect.objectContaining({ type: "usage", stream: "stderr" }),
    ]);

    events.length = 0;
    await expect(runCommand(root, [], { printer })).resolves.toBe(2);
    expect(events).toEqual([
      {
        type: "error",
        error: expect.objectContaining({ kind: "usage", reason: "missing-command" }),
      },
      expect.objectContaining({ type: "usage", stream: "stderr" }),
    ]);

    const onError = vi.fn();
    events.length = 0;
    await expect(runCommand(root, ["unknown"], { printer, onError })).resolves.toBe(2);
    await expect(runCommand(root, ["child"], { printer, onError })).resolves.toBe(2);
    expect(events).toEqual([]);
    expect(onError).toHaveBeenCalledTimes(2);
    expect(onError.mock.calls[0]?.[0]).toBeInstanceOf(HackshError);
    expect(getUsageCommand(onError.mock.calls[0]?.[0] as HackshError)).toBe(root);
    expect(onError.mock.calls[0]?.[0]).toMatchObject({
      message: "Unknown command `unknown`",
      detail: { kind: "usage", reason: "unknown-command" },
    });
    expect(onError.mock.calls[1]?.[0]).toBeInstanceOf(HackshError);
    expect(onError.mock.calls[1]?.[0]).toMatchObject({ detail: { kind: "usage" } });
  });

  it("provides the original selected command and inferred schema on command", async () => {
    const rootArgs = z.object({ rootValue: z.string().default("root") });
    const rootRun = vi.fn();
    const root = defineCommand({
      name: "root",
      args: rootArgs,
      run({ command, args }) {
        expectTypeOf(command).toEqualTypeOf<CommandDef<typeof rootArgs>>();
        expectTypeOf(args).toEqualTypeOf<{ rootValue: string }>();
        rootRun(command, args);
      },
    });
    await expect(runCommand(root, [])).resolves.toBe(0);
    expect(rootRun).toHaveBeenCalledExactlyOnceWith(root, { rootValue: "root" });

    const leafArgs = z.object({ count: z.coerce.number() });
    const leafRun = vi.fn();
    const unnamedLeaf = defineCommand({
      args: leafArgs,
      run({ command, args }) {
        expectTypeOf(command).toEqualTypeOf<CommandDef<typeof leafArgs>>();
        expectTypeOf(args).toEqualTypeOf<{ count: number }>();
        leafRun(command, args);
      },
    });
    const nested = defineCommand({
      name: "top",
      subCommands: {
        group: defineCommand({ subCommands: { leaf: unnamedLeaf } }),
      },
    });
    await expect(runCommand(nested, ["group", "leaf", "--count", "2"])).resolves.toBe(0);
    expect(leafRun).toHaveBeenCalledExactlyOnceWith(unnamedLeaf, { count: 2 });
    expect(leafRun.mock.calls[0]?.[0]).toBe(unnamedLeaf);

    const namedRun = vi.fn();
    const namedLeaf = defineCommand({
      name: "custom",
      run: ({ command }) => {
        namedRun(command);
      },
    });
    const namedRoot = defineCommand({ name: "command", subCommands: { alias: namedLeaf } });
    await expect(runCommand(namedRoot, ["alias"])).resolves.toBe(0);
    expect(namedRun).toHaveBeenCalledExactlyOnceWith(namedLeaf);
    expect(namedRun.mock.calls[0]?.[0]).toBe(namedLeaf);
  });

  it("rejects thrown errors rather than converting them into returned failures", async () => {
    const failure = new Error("thrown failure");
    const printer = { print: vi.fn() };
    for (const command of [
      defineCommand({
        name: "command",
        run() {
          throw failure;
        },
      }),
      defineCommand({
        name: "command",
        async run() {
          throw failure;
        },
      }),
    ]) {
      await expect(runCommand(command, [], { printer })).rejects.toBe(failure);
    }
    expect(printer.print).not.toHaveBeenCalled();
  });

  it("rejects a root command without a name from every entry point and route", async () => {
    const run = vi.fn();
    // The entry point types reject a nameless root, so cast to reach the runtime check.
    const nameless = defineCommand({
      subCommands: { child: defineCommand({ run }) },
      run,
    }) as RootCommandDef;
    const message = /The root command must define a name/;
    const exit = vi.spyOn(process, "exit").mockImplementation((() => undefined) as never);
    for (const argv of [[], ["child"], ["missing"], ["--help"], ["--version"]]) {
      await expect(runCommand(nameless, argv)).rejects.toThrow(message);
      await expect(runTestCommand(nameless, argv)).rejects.toThrow(message);
      await expect(explainCommand(nameless, argv)).rejects.toThrow(message);
      await expect(explainCommand(nameless, argv, { config: true })).rejects.toThrow(message);
      const events: PrintEvent[] = [];
      exit.mockClear();
      await runMain(nameless, { argv, printer: { print: (event) => void events.push(event) } });
      expect(events).toEqual([
        {
          type: "error",
          error: { kind: "unexpected", name: "TypeError", message: expect.stringMatching(message) },
        },
      ]);
      expect(exit).toHaveBeenCalledExactlyOnceWith(1);
    }
    expect(run).not.toHaveBeenCalled();
    expect(() => defineCommand({ run })).not.toThrow();
  });
});

function rootCommandNameTypes(name: string): void {
  const named = defineCommand({ name: "tool", run() {} });
  expectTypeOf(named).toEqualTypeOf<NamedCommandDef<EmptyArgs, {}> & { rootArgs?: undefined }>();
  void runMain(named);
  void runCommand(named, []);
  void runTestCommand(named, []);
  void explainCommand(named, []);

  const fromVariable = defineCommand({ name, subCommands: { child: defineCommand({ run() {} }) } });
  void runCommand(fromVariable, []);

  const withRootArgs = defineCommandWith<{ tenant: string }>()({
    name: "tool",
    args: z.object({ repo: z.string() }),
    rootArgs: z.object({ repo: z.string() }),
    run({ args, rootArgs, data }) {
      expectTypeOf(args).toEqualTypeOf<{ repo: string }>();
      expectTypeOf(rootArgs).toEqualTypeOf<{ repo: string }>();
      expectTypeOf(data).toEqualTypeOf<{ tenant: string }>();
    },
  });
  expectTypeOf(withRootArgs).toExtend<NamedCommandDef<any, {}, any, any>>();

  const nameless = defineCommand({ run() {} });
  expectTypeOf(nameless).toEqualTypeOf<CommandDef<EmptyArgs, {}> & { rootArgs?: undefined }>();
  // @ts-expect-error the root command must define a name
  void runMain(nameless);
  // @ts-expect-error the root command must define a name
  void runCommand(nameless, []);
  // @ts-expect-error the root command must define a name
  void runTestCommand(nameless, []);
  // @ts-expect-error the root command must define a name
  void explainCommand(nameless, []);
  // @ts-expect-error the root command must define a name
  void runMain(defineCommand({ name: undefined }));

  const annotated: CommandDef = named;
  // @ts-expect-error a CommandDef annotation drops the name
  void runCommand(annotated, []);

  void parseArgs(nameless, []);
  void summarizeUsage(nameless);
  void renderUsage(nameless);
  // @ts-expect-error the root command must define a name
  void describeCommandTree(nameless);
}
void rootCommandNameTypes;

describe("returned exit status", () => {
  it.each([0, 1, 42, 255])("returns status %i from sync and async handlers", async (code) => {
    const printer = { print: vi.fn() };
    for (const command of [
      defineCommand({ name: "command", run: () => code }),
      defineCommand({ name: "command", run: async () => code }),
    ]) {
      const result = runCommand(command, [], { printer });
      expectTypeOf(result).toEqualTypeOf<Promise<number>>();
      await expect(result).resolves.toBe(code);
    }
    expect(printer.print).not.toHaveBeenCalled();
  });

  it("normalizes synchronous and asynchronous undefined results to zero", async () => {
    for (const command of [
      defineCommand({ name: "command", run() {} }),
      defineCommand({ name: "command", async run() {} }),
    ]) {
      const result = runCommand(command, []);
      expectTypeOf(result).toEqualTypeOf<Promise<number>>();
      await expect(result).resolves.toBe(0);
    }
  });

  it("returns the asynchronous routed leaf status instead of running its ancestors", async () => {
    const parentRun = vi.fn(() => 3);
    const leafRun = vi.fn(async () => 29);
    const command = defineCommand({
      name: "command",
      run: parentRun,
      subCommands: {
        group: defineCommand({
          run: parentRun,
          subCommands: { leaf: defineCommand({ run: leafRun }) },
        }),
      },
    });
    await expect(runCommand(command, ["group", "leaf"])).resolves.toBe(29);
    expect(leafRun).toHaveBeenCalledOnce();
    expect(parentRun).not.toHaveBeenCalled();
  });

  it.each([
    { label: "negative integer", value: -1 },
    { label: "above maximum", value: 256 },
    { label: "fraction", value: 1.5 },
    { label: "NaN", value: Number.NaN },
    { label: "positive infinity", value: Number.POSITIVE_INFINITY },
    { label: "negative infinity", value: Number.NEGATIVE_INFINITY },
    { label: "null", value: null },
    { label: "string", value: "0" },
    { label: "boolean", value: false },
    { label: "object", value: { ok: false, error: new Error("not an exit status") } },
    { label: "array", value: [] },
    { label: "bigint", value: 0n },
    { label: "symbol", value: Symbol("status") },
    { label: "function", value: () => 0 },
  ])("rejects $label returns from sync and async JavaScript handlers", async ({ value }) => {
    const printer = { print: vi.fn() };
    // JavaScript consumers can return values excluded by the TypeScript contract.
    for (const command of [
      defineCommand({ name: "command", run: () => value as never }),
      defineCommand({ name: "command", run: async () => value as never }),
    ]) {
      await expect(runCommand(command, [], { printer })).rejects.toBeInstanceOf(TypeError);
    }
    expect(printer.print).not.toHaveBeenCalled();
  });

  it("reports thrown and rejected HackshError values and resolves to 1", async () => {
    const failure = new HackshError("expected failure");
    for (const command of [
      defineCommand({
        name: "command",
        run() {
          throw failure;
        },
      }),
      defineCommand({
        name: "command",
        async run() {
          throw failure;
        },
      }),
    ]) {
      const onError = vi.fn();
      await expect(runCommand(command, [], { onError })).resolves.toBe(1);
      expect(onError).toHaveBeenCalledExactlyOnceWith(failure);
    }
  });

  it.each(["failure", null, undefined])(
    "propagates thrown and rejected values unchanged: %s",
    async (failure) => {
      for (const command of [
        defineCommand({
          name: "command",
          run() {
            throw failure;
          },
        }),
        defineCommand({
          name: "command",
          async run() {
            throw failure;
          },
        }),
      ]) {
        await expect(runCommand(command, [])).rejects.toBe(failure);
      }
    },
  );
});

describe("help and version", () => {
  it("routes help and version through the invocation printer as structured events", async () => {
    const events: PrintEvent[] = [];
    const printer: Printer = { print: (event) => void events.push(event) };
    const command = defineCommand({ name: "tool", version: "1.2.3" });

    await expect(runCommand(command, ["--help"], { printer })).resolves.toBe(0);
    await expect(runCommand(command, ["--version"], { printer })).resolves.toBe(0);

    expect(events).toMatchObject([
      { type: "usage", usage: { name: "tool", version: "1.2.3" }, stream: "stdout" },
      { type: "version", version: "1.2.3" },
    ]);
    expect(events[0]).toMatchObject({ text: expect.stringContaining("USAGE tool") });
    expect(events[0]).not.toHaveProperty("command");
  });

  it("serializes async printer events and waits for them before completing", async () => {
    const calls: string[] = [];
    let releaseFirst: (() => void) | undefined;
    let blockNext = true;
    const printer: Printer = {
      async print(event) {
        calls.push(`start:${event.type}`);
        if (blockNext) {
          blockNext = false;
          await new Promise<void>((resolve) => {
            releaseFirst = resolve;
          });
        }
        calls.push(`end:${event.type}`);
      },
    };
    const command = defineCommand({
      name: "tool",
      run({ logger }) {
        logger.info("first");
        logger.info("second");
        return 23;
      },
    });

    let completed = false;
    const invocation = runCommand(command, [], { printer }).then((code) => {
      completed = true;
      return code;
    });
    await vi.waitFor(() => expect(releaseFirst).toBeTypeOf("function"));
    expect(calls).toEqual(["start:log"]);
    expect(completed).toBe(false);

    releaseFirst?.();
    await expect(invocation).resolves.toBe(23);
    expect(calls).toEqual(["start:log", "end:log", "start:log", "end:log"]);
  });

  it("rejects the invocation when an async printer rejects", async () => {
    const failure = new Error("printer failed");
    const printer: Printer = { print: async () => Promise.reject(failure) };

    await expect(runCommand(defineCommand({ name: "tool" }), ["--help"], { printer })).rejects.toBe(
      failure,
    );
  });

  it("shows help for a hidden command without exposing it in parent help", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const root = defineCommand({
      name: "tool",
      subCommands: {
        public: defineCommand({ description: "Public command" }),
        internal: defineCommand({
          hidden: true,
          description: "Internal command",
          args: z.object({ token: z.string().describe("Internal token") }),
        }),
      },
    });

    await runCommand(root, ["--help"]);
    const parentHelp = String(log.mock.calls.at(-1)?.[0]);
    expect(parentHelp).toContain("public  Public command");
    expect(parentHelp).not.toContain("internal");

    await runCommand(root, ["internal", "--help"]);
    const hiddenHelp = String(log.mock.calls.at(-1)?.[0]);
    expect(hiddenHelp).toContain("Internal command (internal)");
    expect(hiddenHelp).toContain("USAGE tool internal [OPTIONS]");
    expect(hiddenHelp).toContain("--token=<token>  Internal token (Required)");
  });

  it("scopes boolean syntax issues across children and builtin bypasses", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const childRun = vi.fn();
    const child = defineCommand({
      args: z.object({ childFlag: z.boolean().catch(false) }),
      allowUnknownArgs: true,
      run: childRun,
    });
    const root = defineCommand({
      name: "root",
      version: "1.0.0",
      args: z.object({ enabled: z.boolean().catch(true) }),
      subCommands: { child },
    });

    const onError = vi.fn();
    await expect(runCommand(root, ["--enabled=no", "child"], { onError })).resolves.toBe(2);
    await expect(runCommand(root, ["child", "--child-flag=no"], { onError })).resolves.toBe(2);
    await expect(runCommand(root, ["child", "--enabled=no"], { onError })).resolves.toBe(2);
    expect(onError.mock.calls.map(([error]) => (error as HackshError).detail)).toMatchObject([
      { kind: "validation", issues: [{ arg: "--enabled", message: "expects true, false, 1, 0" }] },
      {
        kind: "validation",
        issues: [{ arg: "--child-flag", message: "expects true, false, 1, 0" }],
      },
      {
        kind: "validation",
        route: { commandPath: [] },
        issues: [{ arg: "--enabled", message: "expects true, false, 1, 0" }],
      },
    ]);
    expect(childRun).not.toHaveBeenCalled();
    await expect(runCommand(root, ["--enabled=no", "child", "--help"])).resolves.toBe(0);
    await expect(runCommand(root, ["--enabled=no", "--version"])).resolves.toBe(0);
    expect(log.mock.calls.at(-1)?.[0]).toBe("●  1.0.0");
  });

  it("renders the deepest command help and bypasses required validation", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const leaf = defineCommand({
      description: "Create a worktree\nwith a selected branch",
      args: z.object({
        positionals: z.tuple([z.string().describe("Target path").meta({ title: "PATH" })]),
        force: z.boolean().default(false).describe("Overwrite target"),
      }),
      run: vi.fn(),
    });
    const root = defineCommand({ name: "git-worktree", subCommands: { new: leaf } });

    await runCommand(root, ["new", "--help"]);
    const help = String(log.mock.calls[0]?.[0]);
    expect(help).toContain("◆  Create a worktree\n│  with a selected branch (new)");
    expect(help).toContain("USAGE git-worktree new [OPTIONS] <PATH>");
    expect(help).toContain("PATH  Target path (Required)");
    expect(help).toContain("--[no-]force  Overwrite target (Default: false)");
  });

  it("shows root metadata, options, and child listings", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const root = defineCommand({
      name: "tool",
      version: "1.2.3",
      description: "A useful tool",
      args: z.object({
        repo: z.string().optional().meta({ description: "Repository", alias: "R" }),
      }),
      subCommands: {
        child: defineCommand({
          description: "Do work",
          run() {},
        }),
      },
    });
    await runCommand(root, ["--help"]);
    const help = String(log.mock.calls[0]?.[0]);
    expect(help).toContain("A useful tool (tool v1.2.3)");
    expect(help).toContain("-R, --repo=<repo>  Repository");
    expect(help).toContain("COMMANDS");
    expect(help).toContain("child  Do work");
  });

  it("keeps long builtins and lets aliases override short builtins", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const run = vi.fn();
    const root = defineCommand({
      name: "tool",
      version: "1.2.3",
      args: z.object({
        verbose: z.boolean().default(false).meta({ alias: "v" }),
        host: z.boolean().default(false).meta({ alias: "h" }),
      }),
      run,
    });
    await runCommand(root, ["-v", "-h"]);
    expect(run).toHaveBeenCalledWith(
      expect.objectContaining({ args: { verbose: true, host: true } }),
    );
    await runCommand(root, ["--version"]);
    expect(log).toHaveBeenCalledWith("●  1.2.3");
    await runCommand(root, ["--help"]);
    expect(log.mock.calls.at(-1)?.[0]).toContain("USAGE tool");
  });

  it("treats version as a root-only builtin", async () => {
    const childRun = vi.fn();
    const root = defineCommand({
      name: "command",
      version: "1.0.0",
      subCommands: { child: defineCommand({ allowUnknownArgs: true, run: childRun }) },
    });
    await expect(runCommand(root, ["child", "--version"])).resolves.toBe(0);
    expect(childRun).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ rawArgs: expect.objectContaining({ unknown: ["--version"] }) }),
    );
  });

  it.each([["--version"], ["-v"]])(
    "rejects %s as an unknown option when the root has no version",
    async (flag) => {
      const run = vi.fn();
      const onError = vi.fn();
      const root = defineCommand({ name: "tool", run });
      await expect(runCommand(root, [flag], { onError })).resolves.toBe(2);
      expect(run).not.toHaveBeenCalled();
      expect(onError.mock.calls[0]?.[0]).toBeInstanceOf(HackshError);
      expect(onError.mock.calls[0]?.[0]).toMatchObject({
        detail: {
          kind: "validation",
          issues: [expect.objectContaining({ reason: "unexpected-argument", arg: flag })],
        },
      });
    },
  );

  it("keeps --version in rawArgs.unknown on a root without version that allows unknown args", async () => {
    const run = vi.fn();
    const root = defineCommand({ name: "tool", allowUnknownArgs: true, run });
    await expect(runCommand(root, ["--version", "-v"])).resolves.toBe(0);
    expect(run).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        rawArgs: expect.objectContaining({ unknown: ["--version", "-v"] }),
      }),
    );
  });

  it.each([["--version"], ["-v"]])("prints a declared version for %s", async (flag) => {
    const events: PrintEvent[] = [];
    const root = defineCommand({ name: "tool", version: "1.2.3", run: vi.fn() });
    await expect(
      runCommand(root, [flag], { printer: { print: (event) => void events.push(event) } }),
    ).resolves.toBe(0);
    expect(events).toEqual([{ type: "version", version: "1.2.3" }]);
  });

  it("lists built-in flags at the end of OPTIONS", () => {
    const plain = defineCommand({
      name: "pick",
      args: z.object({ all: z.boolean().default(false).meta({ env: "PICK_ALL" }) }),
    });
    expect(renderUsage(plain)).toContain(
      "OPTIONS\n\n  --[no-]all  (Default: false) (Env: PICK_ALL=true|false|1|0)\n  -h, --help  Show help",
    );
    expect(renderUsage(plain)).not.toContain("--version");

    const versioned = defineCommand({
      name: "pick",
      version: "1.0.0",
      args: z.object({ name: z.string().optional().meta({ env: "PICK_NAME" }) }),
      subCommands: { child: defineCommand({ run: vi.fn() }) },
    });
    const text = renderUsage(versioned);
    expect(text).toContain(
      "  --name=<name>  (Env: PICK_NAME)\n  -h, --help  Show help\n  -v, --version  Show version",
    );
    const child = renderUsage(versioned, { commandPath: ["child"] });
    expect(child).toContain("OPTIONS\n\n  -h, --help  Show help");
    expect(child).not.toContain("--version");
    expect(child.split("ROOT OPTIONS")[1]).not.toContain("--help");
  });

  it("drops short built-in flags claimed by a root alias on subcommands", () => {
    const root = defineCommand({
      name: "tool",
      args: z.object({ host: z.string().optional().meta({ alias: "h" }) }),
      subCommands: { child: defineCommand({ run: vi.fn() }) },
    });
    expect(summarizeUsage(root, { commandPath: ["child"] }).builtins).toEqual([
      { name: "help", flags: ["--help"], description: "Show help" },
    ]);
    const child = renderUsage(root, { commandPath: ["child"] });
    expect(child.split("ROOT OPTIONS")[0]).toContain("  --help  Show help");
    expect(child.split("ROOT OPTIONS")[0]).not.toContain("-h, --help");
  });

  it("drops short built-in flags claimed by a user alias", () => {
    const root = defineCommand({
      name: "tool",
      version: "1.0.0",
      args: z.object({ verbose: z.boolean().default(false).meta({ alias: "v" }) }),
    });
    expect(summarizeUsage(root).builtins).toEqual([
      { name: "help", flags: ["-h", "--help"], description: "Show help" },
      { name: "version", flags: ["--version"], description: "Show version" },
    ]);
    expect(renderUsage(root)).toContain("  --version  Show version");
  });

  it("describes built-in flags for each command tree node", () => {
    const tree = describeCommandTree(
      defineCommand({
        name: "tool",
        version: "1.0.0",
        args: z.object({ host: z.string().optional().meta({ alias: "h" }) }),
        subCommands: { child: defineCommand({ version: "2.0.0", run: vi.fn() }) },
      }),
    );
    expect(tree.builtins).toEqual([
      { name: "help", flags: ["--help"], description: "Show help" },
      { name: "version", flags: ["-v", "--version"], description: "Show version" },
    ]);
    expect(tree.commands[0]?.builtins).toEqual([
      { name: "help", flags: ["--help"], description: "Show help" },
    ]);
    expect(describeCommandTree(defineCommand({ name: "plain" })).builtins).toEqual([
      { name: "help", flags: ["-h", "--help"], description: "Show help" },
    ]);
  });

  it("ignores root and child builtin spellings after the passthrough separator", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const rootRun = vi.fn();
    const root = defineCommand({ name: "root", version: "1.0.0", run: rootRun });
    await expect(runCommand(root, ["--", "--help", "-v"])).resolves.toBe(0);
    expect(rootRun).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        rawArgs: expect.objectContaining({ passthrough: ["--help", "-v"] }),
      }),
    );
    expect(log).not.toHaveBeenCalled();

    const childRun = vi.fn();
    const withChild = defineCommand({
      name: "root",
      version: "1.0.0",
      subCommands: { child: defineCommand({ allowUnknownArgs: true, run: childRun }) },
    });
    await expect(runCommand(withChild, ["child", "--", "--help", "-v"])).resolves.toBe(0);
    expect(childRun).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        rawArgs: expect.objectContaining({ passthrough: ["--help", "-v"] }),
      }),
    );
    expect(log).not.toHaveBeenCalled();
  });
});

describe("runMain", () => {
  it.each([undefined, 0])("sets exitCode to zero without forcing exit for %s", async (code) => {
    const exit = vi.spyOn(process, "exit").mockImplementation((() => undefined) as never);
    const printer = { print: vi.fn() };
    const onError = vi.fn();
    for (const command of [
      defineCommand({ name: "command", run: () => code }),
      defineCommand({ name: "command", run: async () => code }),
    ]) {
      process.exitCode = 19;
      await expect(runMain(command, { argv: [], printer, onError })).resolves.toBeUndefined();
      expect(process.exitCode).toBe(0);
    }
    expect(exit).not.toHaveBeenCalled();
    expect(printer.print).not.toHaveBeenCalled();
    expect(onError).not.toHaveBeenCalled();
  });

  it.each(["--help", "--version"])(
    "sets exitCode to zero after %s without forcing exit",
    async (arg) => {
      const exit = vi.spyOn(process, "exit").mockImplementation((() => undefined) as never);
      const run = vi.fn(() => 12);
      const printer = { print: vi.fn() };
      process.exitCode = 19;
      await runMain(defineCommand({ name: "tool", version: "1.0.0", run }), {
        argv: [arg],
        printer,
      });
      expect(process.exitCode).toBe(0);
      expect(exit).not.toHaveBeenCalled();
      expect(run).not.toHaveBeenCalled();
      expect(printer.print).toHaveBeenCalledOnce();
    },
  );

  it.each([0, 31])("drains output before applying returned status %i", async (code) => {
    const sequence: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let started!: () => void;
    const printing = new Promise<void>((resolve) => {
      started = resolve;
    });
    const printer: Printer = {
      async print() {
        started();
        await gate;
        sequence.push("drained");
      },
    };
    const stopped = new Error("process exited");
    const exit = vi.spyOn(process, "exit").mockImplementation(((status?: number) => {
      sequence.push(`exit:${status}`);
      throw stopped;
    }) as never);
    const onError = vi.fn();
    const command = defineCommand({
      name: "command",
      subCommands: {
        child: defineCommand({
          async run({ logger }) {
            logger.info("pending output");
            return code;
          },
        }),
      },
    });
    process.exitCode = 19;
    const main = runMain(command, { argv: ["child"], printer, onError });
    const completion =
      code === 0 ? expect(main).resolves.toBeUndefined() : expect(main).rejects.toBe(stopped);
    await printing;
    expect(exit).not.toHaveBeenCalled();
    expect(process.exitCode).toBe(19);
    release();
    await completion;
    if (code === 0) {
      expect(process.exitCode).toBe(0);
      expect(exit).not.toHaveBeenCalled();
      expect(sequence).toEqual(["drained"]);
    } else {
      expect(exit).toHaveBeenCalledExactlyOnceWith(code);
      expect(sequence).toEqual(["drained", `exit:${code}`]);
    }
    expect(onError).not.toHaveBeenCalled();
  });

  it("propagates a printer failure instead of applying a returned nonzero status", async () => {
    const failure = new Error("printer failed");
    const exit = vi.spyOn(process, "exit").mockImplementation((() => undefined) as never);
    const onError = vi.fn();
    const command = defineCommand({
      name: "command",
      run({ logger }) {
        logger.info("pending output");
        return 23;
      },
    });
    await expect(
      runMain(command, {
        argv: [],
        printer: {
          async print() {
            throw failure;
          },
        },
        onError,
      }),
    ).rejects.toBe(failure);
    expect(exit).not.toHaveBeenCalled();
    expect(onError).not.toHaveBeenCalled();
  });

  it("reports invalid handler returns as unexpected errors and exits with 1", async () => {
    const exit = vi.spyOn(process, "exit").mockImplementation((() => undefined) as never);
    const onError = vi.fn();
    const baseline = [process.listenerCount("SIGINT"), process.listenerCount("SIGTERM")];
    for (const run of [() => 256, async () => null as never]) {
      const events: PrintEvent[] = [];
      exit.mockClear();
      await expect(
        runMain(defineCommand({ name: "command", run }), {
          argv: [],
          printer: { print: (event) => void events.push(event) },
          onError,
        }),
      ).resolves.toBeUndefined();
      expect(events).toEqual([
        {
          type: "error",
          error: {
            kind: "unexpected",
            name: "TypeError",
            message: "Exit code must be an integer from 0 to 255",
          },
        },
      ]);
      expect(exit).toHaveBeenCalledExactlyOnceWith(1);
    }
    expect(onError).not.toHaveBeenCalled();
    expect([process.listenerCount("SIGINT"), process.listenerCount("SIGTERM")]).toEqual(baseline);
  });

  it("reports an application error and drains queued output before the default exit", async () => {
    const sequence: string[] = [];
    class AppError extends HackshError {
      override name = "AppError";
    }
    const failure = new AppError("application failed");
    const events: PrintEvent[] = [];
    const printer: Printer = {
      async print(event) {
        sequence.push(`start:${event.type}`);
        await Promise.resolve();
        events.push(event);
        sequence.push(`end:${event.type}`);
      },
    };
    const exit = vi.spyOn(process, "exit").mockImplementation(((code?: number) => {
      sequence.push(`exit:${code}`);
      throw new Error(`exit:${code}`);
    }) as never);
    const command = defineCommand({
      name: "command",
      run({ logger }) {
        logger.info("before failure");
        throw failure;
      },
    });
    await expect(runMain(command, { argv: [], printer })).rejects.toThrow("exit:1");
    expect(events).toMatchObject([
      { type: "log" },
      { type: "error", error: { name: "AppError", message: "application failed" } },
    ]);
    expect(sequence).toEqual(["start:log", "end:log", "start:error", "end:error", "exit:1"]);
    expect(exit).toHaveBeenCalledExactlyOnceWith(1);
  });

  it("drains pending output after onError handles an expected failure", async () => {
    const sequence: string[] = [];
    class AppError extends HackshError {
      override name = "AppError";
    }
    const failure = new AppError("not ready");
    let release!: () => void;
    let markPrinted!: () => void;
    let markReported!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const printed = new Promise<void>((resolve) => (markPrinted = resolve));
    const reported = new Promise<void>((resolve) => (markReported = resolve));
    const printer: Printer = {
      async print() {
        markPrinted();
        await gate;
        sequence.push("drained");
      },
    };
    const exit = vi.spyOn(process, "exit").mockImplementation(((code?: number) => {
      sequence.push(`exit:${code}`);
      throw new Error(`exit:${code}`);
    }) as never);
    const onError = vi.fn(async (error: HackshError) => {
      expect(error).toBe(failure);
      sequence.push("reported");
      markReported();
    });
    const command = defineCommand({
      name: "command",
      run({ logger }) {
        logger.info("pending output");
        throw failure;
      },
    });
    const main = runMain(command, { argv: [], printer, onError });
    const rejection = expect(main).rejects.toThrow("exit:1");
    await printed;
    await reported;
    expect(exit).not.toHaveBeenCalled();
    release();
    await rejection;
    expect(sequence).toEqual(["reported", "drained", "exit:1"]);
    expect(onError).toHaveBeenCalledExactlyOnceWith(failure);
  });

  it("drains pending output and removes listeners when onError rejects without exiting", async () => {
    const exit = vi.spyOn(process, "exit").mockImplementation((() => undefined) as never);
    const failure = new HackshError("command failed");
    const reportingFailure = new HackshError("reporting failed");
    let release!: () => void;
    let started!: () => void;
    let reported!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const printing = new Promise<void>((resolve) => (started = resolve));
    const reporting = new Promise<void>((resolve) => (reported = resolve));
    const events: PrintEvent[] = [];
    const printer: Printer = {
      async print(event) {
        started();
        await gate;
        events.push(event);
      },
    };
    const onError = vi.fn(async () => {
      reported();
      throw reportingFailure;
    });
    const baseline = [process.listenerCount("SIGINT"), process.listenerCount("SIGTERM")];
    const command = defineCommand({
      name: "command",
      run({ logger }) {
        logger.info("pending output");
        throw failure;
      },
    });
    let settled = false;
    const rejection = expect(runMain(command, { argv: [], onError, printer }))
      .rejects.toBe(reportingFailure)
      .then(() => {
        settled = true;
      });
    await printing;
    await reporting;
    expect(settled).toBe(false);
    release();
    await rejection;
    expect(onError).toHaveBeenCalledExactlyOnceWith(failure);
    expect(exit).not.toHaveBeenCalled();
    expect(events).toMatchObject([{ type: "log" }]);
    expect([process.listenerCount("SIGINT"), process.listenerCount("SIGTERM")]).toEqual(baseline);
  });

  it("routes usage errors through one printer and drains it before exiting two", async () => {
    const sequence: string[] = [];
    const events: PrintEvent[] = [];
    const printer: Printer = {
      async print(event) {
        sequence.push(`start:${event.type}`);
        await Promise.resolve();
        events.push(event);
        sequence.push(`end:${event.type}`);
      },
    };
    vi.spyOn(process, "exit").mockImplementation(((code?: number) => {
      sequence.push(`exit:${code}`);
      throw new Error(`exit:${code}`);
    }) as never);

    await expect(runMain(defineCommand({ name: "tool" }), { argv: [], printer })).rejects.toThrow(
      "exit:2",
    );
    expect(events).toMatchObject([
      { type: "error", error: { name: "HackshError", message: "No command specified" } },
      { type: "usage", stream: "stderr", usage: { name: "tool" } },
    ]);
    expect(sequence).toEqual(["start:error", "end:error", "start:usage", "end:usage", "exit:2"]);
  });

  it.each([
    [new Error("unexpected failure"), "Error", "unexpected failure"],
    [new TypeError("programming bug"), "TypeError", "programming bug"],
    ["primitive failure", "Error", "primitive failure"],
    [42, "Error", "42"],
    [null, "Error", "null"],
    [undefined, "Error", "undefined"],
    [
      Object.assign(new Error("not an expected error"), { name: "HackshError" }),
      "HackshError",
      "not an expected error",
    ],
  ])("reports unexpected thrown values and exits with 1: %s", async (failure, name, message) => {
    const events: PrintEvent[] = [];
    const print = (event: PrintEvent) => void events.push(event);
    const onError = vi.fn();
    const exit = vi.spyOn(process, "exit").mockImplementation((() => undefined) as never);
    const baseline = [process.listenerCount("SIGINT"), process.listenerCount("SIGTERM")];
    for (const command of [
      defineCommand({
        name: "command",
        run() {
          throw failure;
        },
      }),
      defineCommand({
        name: "command",
        async run() {
          throw failure;
        },
      }),
    ]) {
      events.length = 0;
      exit.mockClear();
      await expect(
        runMain(command, { argv: [], printer: { print }, onError }),
      ).resolves.toBeUndefined();
      expect(events).toEqual([{ type: "error", error: { kind: "unexpected", name, message } }]);
      expect(exit).toHaveBeenCalledExactlyOnceWith(1);
      expect([process.listenerCount("SIGINT"), process.listenerCount("SIGTERM")]).toEqual(baseline);
    }
    expect(onError).not.toHaveBeenCalled();
  });

  it("writes the stack of an unexpected error as a debug log after the error", async () => {
    const exit = vi.spyOn(process, "exit").mockImplementation((() => undefined) as never);
    const failure = new Error("boom");
    const events: PrintEvent[] = [];
    await runMain(
      defineCommand({
        name: "tool",
        run() {
          throw failure;
        },
      }),
      { argv: [], logLevel: "debug", printer: { print: (event) => void events.push(event) } },
    );
    expect(events).toEqual([
      { type: "error", error: { kind: "unexpected", name: "Error", message: "boom" } },
      {
        type: "log",
        record: {
          level: "debug",
          kind: "message",
          category: ["tool"],
          message: failure.stack,
          rawMessage: failure.stack,
          properties: {
            error: expect.objectContaining({ kind: "error", name: "Error", message: "boom" }),
          },
          timestamp: expect.any(Number),
        },
      },
    ]);
    expect(exit).toHaveBeenCalledExactlyOnceWith(1);
  });

  it("shows the unexpected error stack when <CLI_NAME>_LOG_LEVEL is debug", async () => {
    vi.spyOn(process, "exit").mockImplementation((() => undefined) as never);
    const events: PrintEvent[] = [];
    await runMain(
      defineCommand({
        name: "tool",
        run: () => 300,
      }),
      {
        argv: [],
        env: { TOOL_LOG_LEVEL: "debug" },
        printer: { print: (event) => void events.push(event) },
      },
    );
    expect(events).toMatchObject([
      {
        type: "error",
        error: { kind: "unexpected", message: "Exit code must be an integer from 0 to 255" },
      },
      {
        type: "log",
        record: {
          level: "debug",
          message: expect.stringContaining("TypeError: Exit code must be an integer from 0 to 255"),
        },
      },
    ]);
  });

  it("uses the thrown string as the stack log message", async () => {
    vi.spyOn(process, "exit").mockImplementation((() => undefined) as never);
    const events: PrintEvent[] = [];
    await runMain(
      defineCommand({
        name: "tool",
        run() {
          throw "plain failure";
        },
      }),
      { argv: [], logLevel: "debug", printer: { print: (event) => void events.push(event) } },
    );
    expect(events).toMatchObject([
      { type: "error", error: { kind: "unexpected", name: "Error", message: "plain failure" } },
      {
        type: "log",
        record: { message: "plain failure", properties: { error: "plain failure" } },
      },
    ]);
  });

  it("formats unexpected errors by default even when onError is set", async () => {
    const exit = vi.spyOn(process, "exit").mockImplementation((() => undefined) as never);
    const onError = vi.fn();
    const events: PrintEvent[] = [];
    await runMain(
      defineCommand({
        name: "tool",
        run() {
          throw new Error("boom");
        },
      }),
      { argv: [], onError, printer: { print: (event) => void events.push(event) } },
    );
    expect(onError).not.toHaveBeenCalled();
    expect(events).toEqual([
      { type: "error", error: { kind: "unexpected", name: "Error", message: "boom" } },
    ]);
    expect(exit).toHaveBeenCalledExactlyOnceWith(1);
  });

  it("prints an unexpected error as a formatted message without the stack by default", async () => {
    vi.spyOn(process, "exit").mockImplementation((() => undefined) as never);
    const stderr: string[] = [];
    await runMain(
      defineCommand({
        name: "tool",
        run() {
          throw new Error("boom");
        },
      }),
      {
        argv: [],
        env: {},
        stdout: { isTTY: false, write: () => undefined },
        stderr: { isTTY: false, write: (text) => void stderr.push(text) },
      },
    );
    const text = stderr.join("");
    expect(text).toContain("boom");
    expect(text).not.toContain("at ");
  });

  it("drains pending output before exiting after an unexpected failure and removes listeners", async () => {
    const failure = new Error("unexpected failure");
    let release!: () => void;
    let started!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const printing = new Promise<void>((resolve) => (started = resolve));
    const events: PrintEvent[] = [];
    const printer: Printer = {
      async print(event) {
        started();
        await gate;
        events.push(event);
      },
    };
    const exit = vi.spyOn(process, "exit").mockImplementation((() => undefined) as never);
    const onError = vi.fn();
    const baseline = [process.listenerCount("SIGINT"), process.listenerCount("SIGTERM")];
    const command = defineCommand({
      name: "command",
      run({ logger }) {
        logger.info("pending output");
        throw failure;
      },
    });
    let settled = false;
    const main = runMain(command, { argv: [], printer, onError });
    const completion = expect(main)
      .resolves.toBeUndefined()
      .then(() => {
        settled = true;
      });
    await printing;
    expect(settled).toBe(false);
    expect(exit).not.toHaveBeenCalled();
    release();
    await completion;
    expect(events).toMatchObject([
      { type: "log", record: { level: "info" } },
      { type: "error", error: { kind: "unexpected", message: "unexpected failure" } },
    ]);
    expect(onError).not.toHaveBeenCalled();
    expect(exit).toHaveBeenCalledExactlyOnceWith(1);
    expect([process.listenerCount("SIGINT"), process.listenerCount("SIGTERM")]).toEqual(baseline);
  });

  it("summarizes Error causes and custom properties without retaining the thrown object", async () => {
    const events: PrintEvent[] = [];
    vi.spyOn(process, "exit").mockImplementation((() => {
      throw new Error("stopped");
    }) as never);
    const cause = new Error("root cause");
    const failure = Object.assign(new HackshError("boom", undefined, { cause }), {
      code: "E_BOOM",
      retryable: false,
    });

    await expect(
      runMain(
        defineCommand({
          name: "command",
          run() {
            throw failure;
          },
        }),
        { argv: [], printer: { print: (event) => void events.push(event) } },
      ),
    ).rejects.toThrow("stopped");

    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      type: "error",
      error: {
        kind: "error",
        name: "HackshError",
        message: "boom",
        cause: { kind: "error", name: "Error", message: "root cause" },
        properties: { code: "E_BOOM", retryable: false },
      },
    });
    expect(events[0]).not.toHaveProperty("message");
    expect(events[0]).not.toHaveProperty("error.command");
    expect(events[0]).not.toHaveProperty("error", failure);
  });

  it("summarizes an actual validation error used as a cause without schema leakage", async () => {
    const invalid = defineCommand({
      name: "invalid",
      args: z.object({ count: z.number() }),
      run: vi.fn(),
    });
    const validation = await parseArgs(invalid, ["--count", "nope"]).then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(validation).toBeInstanceOf(HackshError);
    expect((validation as HackshError).detail.kind).toBe("validation");
    const failure = new HackshError("wrapped", undefined, { cause: validation });
    (validation as HackshError & { related: Error }).related = failure;
    const events: PrintEvent[] = [];
    vi.spyOn(process, "exit").mockImplementation((() => {
      throw new Error("stopped");
    }) as never);

    await expect(
      runMain(
        defineCommand({
          name: "command",
          run() {
            throw failure;
          },
        }),
        { argv: [], printer: { print: (event) => void events.push(event) } },
      ),
    ).rejects.toThrow("stopped");

    const event = events[0];
    if (event?.type !== "error") throw new Error("Expected an error event");
    expect(event.error).toMatchObject({
      kind: "error",
      cause: {
        kind: "validation",
        issues: [{ arg: "--count", reason: "invalid-value" }],
      },
    });
    const cause = event.error.cause as {
      properties: { related: { cause: unknown } };
    };
    expect(cause).not.toHaveProperty("command");
    expect(cause.properties.related).toBe(event.error);
    expect(cause).not.toHaveProperty("issues.0.zod");
  });

  it.each([new Error("printer failed"), new HackshError("printer failed")])(
    "propagates printer rejection on a successful main invocation: %s",
    async (failure) => {
      const exit = vi.spyOn(process, "exit").mockImplementation((() => undefined) as never);
      const onError = vi.fn();
      const print = vi.fn(async () => {
        throw failure;
      });
      const baseline = [process.listenerCount("SIGINT"), process.listenerCount("SIGTERM")];

      await expect(
        runMain(defineCommand({ name: "tool" }), {
          argv: ["--help"],
          printer: { print },
          onError,
        }),
      ).rejects.toBe(failure);
      expect(exit).not.toHaveBeenCalled();
      expect(onError).not.toHaveBeenCalled();
      expect(print).toHaveBeenCalledOnce();
      expect([process.listenerCount("SIGINT"), process.listenerCount("SIGTERM")]).toEqual(baseline);
    },
  );

  it("omits hidden commands from usage reported for an unknown command", async () => {
    const exit = vi.spyOn(process, "exit").mockImplementation(((code?: number) => {
      throw new Error(`exit:${code}`);
    }) as never);
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const command = defineCommand({
      name: "tool",
      subCommands: {
        public: defineCommand({ description: "Public command" }),
        internal: defineCommand({ description: "Internal command", hidden: true }),
      },
    });

    await expect(runMain(command, { argv: ["unknown"] })).rejects.toThrow("exit:2");
    expect(exit).toHaveBeenCalledWith(2);
    const output = error.mock.calls.map(([value]) => String(value)).join("\n");
    expect(output).toContain("Unknown command `unknown`");
    expect(output).toContain("public  Public command");
    expect(output).not.toContain("internal");
  });

  it("uses explicit, empty, and omitted argv with the documented precedence", async () => {
    const seen: string[] = [];
    const command = defineCommand({
      name: "command",
      args: z.object({ value: z.string().default("empty") }),
      run({ args }) {
        seen.push(args.value);
      },
    });
    vi.spyOn(process, "argv", "get").mockReturnValue(["node", "cli", "--value", "process"]);

    await runMain(command, { argv: ["--value", "explicit"] });
    await runMain(command, { argv: [] });
    await runMain(command);
    expect(seen).toEqual(["explicit", "empty", "process"]);
  });

  it("propagates pending printer rejection after onError succeeds without exiting", async () => {
    const exit = vi.spyOn(process, "exit").mockImplementation((() => undefined) as never);
    const failure = new HackshError("command failed");
    const printerFailure = new Error("printer failed");
    const onError = vi.fn();
    const command = defineCommand({
      name: "tool",
      run({ logger }) {
        logger.info("pending output");
        throw failure;
      },
    });

    await expect(
      runMain(command, {
        argv: [],
        printer: { print: async () => Promise.reject(printerFailure) },
        onError,
      }),
    ).rejects.toBe(printerFailure);
    expect(onError).toHaveBeenCalledWith(failure);
    expect(exit).not.toHaveBeenCalled();
  });

  it("propagates rejection from the default error reporter without forcing an exit", async () => {
    const failure = new HackshError("command failed");
    const printerFailure = new HackshError("reporter failed");
    const print = vi.fn(async () => {
      throw printerFailure;
    });
    const exit = vi.spyOn(process, "exit").mockImplementation((() => undefined) as never);
    const baseline = [process.listenerCount("SIGINT"), process.listenerCount("SIGTERM")];
    await expect(
      runMain(
        defineCommand({
          name: "command",
          run() {
            throw failure;
          },
        }),
        {
          argv: [],
          printer: { print },
        },
      ),
    ).rejects.toBe(printerFailure);
    expect(print).toHaveBeenCalledOnce();
    expect(exit).not.toHaveBeenCalled();
    expect([process.listenerCount("SIGINT"), process.listenerCount("SIGTERM")]).toEqual(baseline);
  });

  it("uses process argv, replaces reporting with async onError, and exits one", async () => {
    vi.spyOn(process, "argv", "get").mockReturnValue(["node", "cli", "--bad"]);
    const exit = vi.spyOn(process, "exit").mockImplementation(((code?: number) => {
      throw new Error(`exit:${code}`);
    }) as never);
    const onError = vi.fn(async () => Promise.resolve());
    const printer = { print: vi.fn() };
    const command = defineCommand({
      name: "command",
      allowUnknownArgs: true,
      run: () => {
        throw new HackshError("boom");
      },
    });
    await expect(runMain(command, { onError, printer })).rejects.toThrow("exit:1");
    expect(onError).toHaveBeenCalledWith(expect.objectContaining({ message: "boom" }));
    expect(exit).toHaveBeenCalledWith(1);
    expect(printer.print).not.toHaveBeenCalled();
  });

  it("prints usage errors and other expected errors differently", async () => {
    vi.spyOn(process, "argv", "get").mockReturnValue(["node", "cli"]);
    vi.spyOn(process, "exit").mockImplementation((() => {
      throw new Error("stopped");
    }) as never);
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);

    await expect(runMain(defineCommand({ name: "empty" }))).rejects.toThrow("stopped");
    expect(error).toHaveBeenCalledWith(
      [
        "■  No command specified",
        "│    reason: missing-command",
        "│    route: {",
        "│        candidates: [],",
        "│        commandPath: []",
        "│      }",
      ].join("\n"),
    );
    expect(error).toHaveBeenCalledWith(expect.stringContaining("USAGE empty"));
    error.mockClear();

    await expect(
      runMain(
        defineCommand({
          name: "command",
          run: () => {
            throw new HackshError("boom");
          },
        }),
        {},
      ),
    ).rejects.toThrow("stopped");
    expect(error).toHaveBeenCalledWith("■  boom");
  });

  it.each([
    { commandPath: [], synopsis: "demo", reason: undefined },
    { commandPath: [], synopsis: "demo", reason: "conflicting-options" },
    { commandPath: ["deploy", "apply"], synopsis: "demo deploy apply", reason: undefined },
    {
      commandPath: ["deploy", "apply"],
      synopsis: "demo deploy apply",
      reason: "conflicting-options",
    },
  ])(
    "reports usage for $synopsis without an explicit command ($reason)",
    async ({ commandPath, synopsis, reason }) => {
      const message = "Use --all or --name, not both";
      const failure =
        reason === undefined
          ? new HackshError(message, { kind: "usage" })
          : new HackshError(message, { kind: "usage", reason });
      const run = () => {
        throw failure;
      };
      const apply = defineCommand({ run });
      const root = defineCommand({
        name: "demo",
        run,
        subCommands: { deploy: defineCommand({ subCommands: { apply } }) },
      });
      vi.spyOn(process, "exit").mockImplementation(((code?: number) => {
        throw new Error(`exit:${code}`);
      }) as never);
      const print = vi.fn<Printer["print"]>();

      await expect(
        runMain(root, { argv: commandPath, env: {}, printer: { print } }),
      ).rejects.toThrow("exit:2");
      expect(getUsageCommand(failure)).toBe(commandPath.length === 0 ? root : apply);
      expect(failure.detail).toMatchObject({ kind: "usage", route: { commandPath } });
      expect(print).toHaveBeenNthCalledWith(
        1,
        expect.objectContaining({
          type: "error",
          error: expect.objectContaining({
            message,
            ...(reason === undefined ? {} : { reason }),
            route: { commandPath },
          }),
        }),
      );
      expect(print).toHaveBeenNthCalledWith(
        2,
        expect.objectContaining({
          type: "usage",
          stream: "stderr",
          text: expect.stringContaining(`USAGE ${synopsis} [OPTIONS]`),
        }),
      );
    },
  );

  it.each([{ commandPath: undefined }, { commandPath: ["deploy", "missing"] }])(
    "reports only the error when there is no command and the path is $commandPath",
    async ({ commandPath }) => {
      const root = defineCommand({ name: "demo", subCommands: { deploy: defineCommand({}) } });
      const print = vi.fn<Printer["print"]>();
      const failure = new HackshError(
        "invalid usage",
        commandPath === undefined ? { kind: "usage" } : { kind: "usage", route: { commandPath } },
      );

      expect(getUsageCommand(failure)).toBeUndefined();
      await reportCommandError(failure, { print }, root);
      expect(print).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          type: "error",
          error: expect.objectContaining({ message: "invalid usage" }),
        }),
      );
    },
  );

  it("reports routed usage from a command path alone", async () => {
    const root = defineCommand({ name: "demo", subCommands: { deploy: defineCommand({}) } });
    const print = vi.fn<Printer["print"]>();
    const failure = new HackshError("invalid usage", {
      kind: "usage",
      route: { commandPath: ["deploy"] },
    });

    expect(getUsageCommand(failure)).toBeUndefined();
    await reportCommandError(failure, { print }, root);
    expect(print).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        type: "usage",
        stream: "stderr",
        text: expect.stringContaining("USAGE demo deploy [OPTIONS]"),
      }),
    );
  });

  it("reports only the error without usage for invalid-environment", async () => {
    const root = defineCommand({ name: "demo", subCommands: { deploy: defineCommand({}) } });
    const print = vi.fn<Printer["print"]>();
    const failure = setUsageCommand(
      new HackshError("Invalid log level", {
        kind: "usage",
        route: { commandPath: [] },
        reason: "invalid-environment",
      }),
      root,
    );

    await reportCommandError(failure, { print }, root);
    expect(print).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        type: "error",
        error: expect.objectContaining({
          kind: "usage",
          reason: "invalid-environment",
          message: "Invalid log level",
        }),
      }),
    );

    print.mockClear();
    await expect(
      runCommand(root, [], { env: { DEMO_LOG_LEVEL: "verbose" }, printer: { print } }),
    ).resolves.toBe(2);
    expect(print).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        type: "error",
        error: expect.objectContaining({
          kind: "usage",
          reason: "invalid-environment",
        }),
      }),
    );
  });

  it("uses the same pretty error mark regardless of error class name", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.spyOn(process, "exit").mockImplementation((() => {
      throw new Error("stopped");
    }) as never);

    class RenamedUsageError extends HackshError {
      override name = "RenamedUsageError";
    }
    const usageCommand = defineCommand({ name: "tool" });
    await expect(
      runMain(
        defineCommand({
          name: "command",
          run() {
            throw setUsageCommand(
              new RenamedUsageError("usage failed", { kind: "usage" }),
              usageCommand,
            );
          },
        }),
        { argv: [], env: {} },
      ),
    ).rejects.toThrow("stopped");
    expect(error).toHaveBeenCalledWith("■  usage failed");
    expect(error).not.toHaveBeenCalledWith("■  Error: usage failed");

    error.mockClear();
    class AppError extends HackshError {
      override name = "AppError";
    }
    const failure = new AppError("application failed");
    await expect(
      runMain(
        defineCommand({
          name: "command",
          run() {
            throw failure;
          },
        }),
        { argv: [], env: {} },
      ),
    ).rejects.toThrow("stopped");
    expect(error).toHaveBeenCalledWith("■  application failed");
  });
});

describe("exit HackshError", () => {
  it("reports and resolves to its exit code from runCommand", async () => {
    const failure = new HackshError("lint failed", { kind: "exit", exitCode: 3 });
    const command = defineCommand({
      name: "command",
      run() {
        throw failure;
      },
    });
    const events: PrintEvent[] = [];
    const printer: Printer = { print: (event) => void events.push(event) };
    await expect(runCommand(command, [], { printer })).resolves.toBe(3);
    expect(events).toEqual([
      { type: "error", error: expect.objectContaining({ message: "lint failed" }) },
    ]);
    const onError = vi.fn();
    await expect(runCommand(command, [], { onError })).resolves.toBe(3);
    expect(onError).toHaveBeenCalledExactlyOnceWith(failure);
    expect(failure).toMatchObject({ name: "HackshError", detail: { kind: "exit", exitCode: 3 } });

    events.length = 0;
    const silentCommand = defineCommand({
      name: "command",
      run() {
        throw new HackshError("", { kind: "exit", exitCode: 3 });
      },
    });
    await expect(runCommand(silentCommand, [], { printer })).resolves.toBe(3);
    expect(events).toEqual([]);
  });

  it("accepts only integer exit codes from 0 to 255", () => {
    expect(new HackshError("", { kind: "exit", exitCode: 0 }).detail).toEqual({
      kind: "exit",
      exitCode: 0,
    });
    expect(new HackshError("", { kind: "exit", exitCode: 255 }).detail).toEqual({
      kind: "exit",
      exitCode: 255,
    });
    for (const code of [-1, 256, 1.5, Number.NaN]) {
      expect(() => new HackshError("", { kind: "exit", exitCode: code })).toThrow(TypeError);
    }
  });

  it("lets runMain resolve without forcing exit whether zero is returned or thrown", async () => {
    const stopped = new Error("process exited");
    const exit = vi.spyOn(process, "exit").mockImplementation((() => {
      throw stopped;
    }) as never);
    const printer = { print: vi.fn() };
    for (const run of [
      () => 0,
      () => {
        throw new HackshError("", { kind: "exit", exitCode: 0 });
      },
    ]) {
      process.exitCode = 19;
      const command = defineCommand({ name: "command", run });
      await expect(runMain(command, { argv: [], printer })).resolves.toBeUndefined();
      expect(process.exitCode).toBe(0);
    }
    expect(exit).not.toHaveBeenCalled();
    expect(printer.print).not.toHaveBeenCalled();
  });

  it("sets the runMain exit code and reports only a non-empty message", async () => {
    vi.spyOn(process, "exit").mockImplementation(((code?: number) => {
      throw new Error(`exit:${code}`);
    }) as never);
    const events: PrintEvent[] = [];
    const printer: Printer = { print: (event) => void events.push(event) };
    const exitWith = (error: HackshError) =>
      defineCommand({
        name: "command",
        run() {
          throw error;
        },
      });

    await expect(
      runMain(exitWith(new HackshError("", { kind: "exit", exitCode: 3 })), { argv: [], printer }),
    ).rejects.toThrow("exit:3");
    expect(events).toEqual([]);

    await expect(
      runMain(exitWith(new HackshError("lint failed", { kind: "exit", exitCode: 4 })), {
        argv: [],
        printer,
      }),
    ).rejects.toThrow("exit:4");
    expect(events).toMatchObject([
      { type: "error", error: { name: "HackshError", message: "lint failed" } },
    ]);

    const failure = new HackshError("", { kind: "exit", exitCode: 5 });
    const onError = vi.fn();
    await expect(runMain(exitWith(failure), { argv: [], onError })).rejects.toThrow("exit:5");
    expect(onError).toHaveBeenCalledWith(failure);
  });
});

describe("invocation signal", () => {
  it("gives each invocation an unaborted signal that follows only its own external signal", async () => {
    const controller = new AbortController();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const seen: AbortSignal[] = [];
    const command = defineCommand({
      name: "command",
      async run({ signal }) {
        expect(signal.aborted).toBe(false);
        seen.push(signal);
        await gate;
        expect(signal.aborted).toBe(signal === seen[0]);
      },
    });

    const linked = runCommand(command, [], { signal: controller.signal });
    const separate = runCommand(command, []);
    await vi.waitFor(() => expect(seen).toHaveLength(2));
    controller.abort();
    release();

    await expect(linked).resolves.toBe(0);
    await expect(separate).resolves.toBe(0);
  });

  it("rejects with the reason of an already aborted signal without running", async () => {
    const reason = new Error("stopped before start");
    const run = vi.fn();

    await expect(
      runCommand(defineCommand({ name: "command", run }), [], {
        signal: AbortSignal.abort(reason),
      }),
    ).rejects.toBe(reason);
    expect(run).not.toHaveBeenCalled();
  });
});

describe("runMain signals", () => {
  const signalListeners = () => [process.listenerCount("SIGINT"), process.listenerCount("SIGTERM")];

  function throwingExit() {
    return vi.spyOn(process, "exit").mockImplementation(((code?: number) => {
      throw new Error(`exit:${code}`);
    }) as never);
  }

  function waitForAbort() {
    let started!: () => void;
    const running = new Promise<void>((resolve) => (started = resolve));
    const reasons: unknown[] = [];
    const command = defineCommand({
      name: "command",
      run({ signal }) {
        return new Promise<void>((resolve) => {
          signal.addEventListener("abort", () => {
            reasons.push(signal.reason);
            resolve();
          });
          started();
        });
      },
    });
    return { command, running, reasons };
  }

  it.each([
    ["SIGINT", 130],
    ["SIGTERM", 143],
  ] as const)("aborts run on %s and exits %i after it settles", async (name, code) => {
    throwingExit();
    const baseline = signalListeners();
    const { command, running, reasons } = waitForAbort();

    const main = runMain(command, { argv: [], printer: { print: () => undefined } });
    await running;
    process.emit(name);

    await expect(main).rejects.toThrow(`exit:${code}`);
    expect(reasons).toEqual([
      expect.objectContaining({ name: "AbortError", message: `Received ${name}` }),
    ]);
    expect(signalListeners()).toEqual(baseline);
  });

  it("forces exit on a second signal while run ignores the abort", async () => {
    const exit = vi.spyOn(process, "exit").mockImplementation((() => undefined) as never);
    const baseline = signalListeners();
    let finish!: () => void;
    let started!: () => void;
    const running = new Promise<void>((resolve) => (started = resolve));
    const command = defineCommand({
      name: "command",
      async run() {
        started();
        await new Promise<void>((resolve) => (finish = resolve));
      },
    });

    const main = runMain(command, { argv: [], printer: { print: () => undefined } });
    await running;
    process.emit("SIGINT");
    expect(exit).not.toHaveBeenCalled();
    process.emit("SIGINT");
    expect(exit).toHaveBeenCalledExactlyOnceWith(130);

    finish();
    await main;
    expect(signalListeners()).toEqual(baseline);
  });

  it.each([
    ["SIGINT", 130],
    ["SIGTERM", 143],
  ] as const)("handles rejection with its own %s reason without reporting", async (name, code) => {
    const exit = throwingExit();
    const baseline = signalListeners();
    let started!: () => void;
    const running = new Promise<void>((resolve) => (started = resolve));
    const print = vi.fn();
    const onError = vi.fn();
    const command = defineCommand({
      name: "command",
      run({ signal }) {
        return new Promise<never>((_resolve, reject) => {
          signal.addEventListener("abort", () => reject(signal.reason));
          started();
        });
      },
    });

    const main = runMain(command, {
      argv: [],
      printer: { print },
      onError,
    });
    await running;
    process.emit(name);

    await expect(main).rejects.toThrow(`exit:${code}`);
    expect(exit).toHaveBeenCalledExactlyOnceWith(code);
    expect(print).not.toHaveBeenCalled();
    expect(onError).not.toHaveBeenCalled();
    expect(signalListeners()).toEqual(baseline);
  });

  it.each([
    new Error("unrelated failure"),
    new DOMException("unrelated cancellation", "AbortError"),
    "unrelated primitive",
  ])(
    "reports an unrelated rejection during abort and exits with the signal status: %s",
    async (failure) => {
      const exit = vi.spyOn(process, "exit").mockImplementation((() => undefined) as never);
      const baseline = signalListeners();
      let started!: () => void;
      const running = new Promise<void>((resolve) => (started = resolve));
      const print = vi.fn();
      const onError = vi.fn();
      const command = defineCommand({
        name: "command",
        run({ signal }) {
          return new Promise<never>((_resolve, reject) => {
            signal.addEventListener("abort", () => reject(failure));
            started();
          });
        },
      });
      const main = runMain(command, { argv: [], printer: { print }, onError });
      const completion = expect(main).resolves.toBeUndefined();
      await running;
      process.emit("SIGINT");
      await completion;
      expect(print).toHaveBeenCalledExactlyOnceWith({
        type: "error",
        error: expect.objectContaining({ kind: "unexpected" }),
      });
      expect(onError).not.toHaveBeenCalled();
      expect(exit).toHaveBeenCalledExactlyOnceWith(130);
      expect(signalListeners()).toEqual(baseline);
    },
  );

  it("propagates a drain failure instead of exiting after signal cancellation", async () => {
    const failure = new Error("printer failed");
    const exit = vi.spyOn(process, "exit").mockImplementation((() => undefined) as never);
    const baseline = signalListeners();
    let started!: () => void;
    const running = new Promise<void>((resolve) => (started = resolve));
    const onError = vi.fn();
    const print = vi.fn(async () => {
      throw failure;
    });
    const command = defineCommand({
      name: "command",
      run({ signal, logger }) {
        logger.info("pending output");
        return new Promise<never>((_resolve, reject) => {
          signal.addEventListener("abort", () => reject(signal.reason));
          started();
        });
      },
    });
    const main = runMain(command, { argv: [], printer: { print }, onError });
    const rejection = expect(main).rejects.toBe(failure);
    await running;
    process.emit("SIGTERM");
    await rejection;
    expect(print).toHaveBeenCalledOnce();
    expect(onError).not.toHaveBeenCalled();
    expect(exit).not.toHaveBeenCalled();
    expect(signalListeners()).toEqual(baseline);
  });

  it("removes its listeners after success, failure, and a rejected onError", async () => {
    throwingExit();
    const baseline = signalListeners();
    const failing = defineCommand({
      name: "command",
      run() {
        throw new HackshError("boom");
      },
    });

    await runMain(defineCommand({ name: "command", run() {} }), { argv: [] });
    expect(signalListeners()).toEqual(baseline);
    await expect(
      runMain(failing, { argv: [], printer: { print: () => undefined } }),
    ).rejects.toThrow("exit:1");
    expect(signalListeners()).toEqual(baseline);
    await expect(
      runMain(failing, {
        argv: [],
        onError: () => Promise.reject(new Error("reporting failed")),
      }),
    ).rejects.toThrow("reporting failed");
    expect(signalListeners()).toEqual(baseline);
  });

  it("keeps a running invocation subscribed after another one finishes", async () => {
    throwingExit();
    const baseline = signalListeners();
    const { command, running, reasons } = waitForAbort();

    const main = runMain(command, { argv: [], printer: { print: () => undefined } });
    await running;
    await runMain(defineCommand({ name: "command", run() {} }), { argv: [] });
    process.emit("SIGINT");

    await expect(main).rejects.toThrow("exit:130");
    expect(reasons).toHaveLength(1);
    expect(signalListeners()).toEqual(baseline);
  });
});

describe("exitCodes", () => {
  const silent = { print: () => undefined };
  const overrides = {
    usage: 11,
    stdin: 12,
    pipe: 13,
    error: 14,
    unexpected: 15,
  } satisfies Required<ExitCodeOverrides>;
  const failing = (error: unknown) =>
    defineCommand({
      name: "tool",
      run() {
        throw error;
      },
    });

  it("lists every category in the overrides type", () => {
    expectTypeOf<keyof Required<ExitCodeOverrides>>().toEqualTypeOf<ExitCodeCategory>();
  });

  it.each<[string, HackshError, number, number]>([
    ["usage", new HackshError("bad", { kind: "usage" }), 2, 11],
    [
      "validation",
      new HackshError("bad", { kind: "validation", reason: "invalid-arguments", issues: [] }),
      2,
      11,
    ],
    ["stdin", new HackshError("bad", { kind: "stdin", reason: "empty" }), 1, 12],
    ["stdin tty", new HackshError("bad", { kind: "stdin", reason: "tty" }), 2, 12],
    ["pipe", new HackshError("bad", { kind: "pipe", reason: "write-error" }), 1, 13],
    ["other HackshError", new HackshError("bad"), 1, 14],
  ])("maps a %s error", async (_, error, fallback, mapped) => {
    const command = failing(error);
    await expect(runCommand(command, [], { printer: silent })).resolves.toBe(fallback);
    await expect(runCommand(command, [], { printer: silent, exitCodes: overrides })).resolves.toBe(
      mapped,
    );
  });

  it("keeps the default for a category it does not override", async () => {
    await expect(
      runCommand(failing(new HackshError("bad")), [], {
        printer: silent,
        exitCodes: { usage: 9 },
      }),
    ).resolves.toBe(1);
  });

  it("does not remap exit HackshError or a cancelled prompt", async () => {
    const cancelled = new HackshError("cancelled", {
      kind: "prompt",
      reason: "cancelled",
      prompt: { kind: "text", message: "Name" },
    });
    await expect(
      runCommand(failing(new HackshError("", { kind: "exit", exitCode: 7 })), [], {
        printer: silent,
        exitCodes: overrides,
      }),
    ).resolves.toBe(7);
    await expect(runCommand(failing(cancelled), [], { printer: silent })).resolves.toBe(130);
    await expect(
      runCommand(failing(cancelled), [], { printer: silent, exitCodes: overrides }),
    ).resolves.toBe(130);
  });

  it("maps an unknown command and still calls onError", async () => {
    const root = defineCommand({
      name: "tool",
      subCommands: { child: defineCommand({ run: () => undefined }) },
    });
    const onError = vi.fn();
    await expect(runCommand(root, ["nope"], { onError, exitCodes: { usage: 1 } })).resolves.toBe(1);
    expect(onError).toHaveBeenCalledExactlyOnceWith(expect.any(HackshError));
    expect(onError.mock.calls[0]?.[0]).toMatchObject({ detail: { kind: "usage" } });
  });

  it("maps a HackshError from output preparation", async () => {
    const run = vi.fn();
    await expect(
      runCommand(defineCommand({ name: "tool", run }), [], {
        env: { TOOL_LOG_LEVEL: "verbose" },
        printer: silent,
        exitCodes: { usage: 3 },
      }),
    ).resolves.toBe(3);
    expect(run).not.toHaveBeenCalled();
  });

  it("still rejects an unexpected error from runCommand", async () => {
    const failure = new Error("boom");
    await expect(
      runCommand(failing(failure), [], { printer: silent, exitCodes: overrides }),
    ).rejects.toBe(failure);
  });

  it("maps an unexpected error reported by runMain", async () => {
    const exit = vi.spyOn(process, "exit").mockImplementation((() => undefined) as never);
    await runMain(failing(new Error("boom")), {
      argv: [],
      printer: silent,
      exitCodes: overrides,
    });
    expect(exit).toHaveBeenCalledExactlyOnceWith(15);
  });

  it("maps an unexpected error from output preparation in runMain", async () => {
    const exit = vi.spyOn(process, "exit").mockImplementation((() => undefined) as never);
    await runMain(defineCommand({ name: "tool", run: vi.fn() }), {
      argv: [],
      printer: silent,
      logLevel: "verbose" as never,
      exitCodes: { unexpected: 4 },
    });
    expect(exit).toHaveBeenCalledExactlyOnceWith(4);
  });

  it("maps a HackshError in runMain", async () => {
    const exit = vi.spyOn(process, "exit").mockImplementation((() => undefined) as never);
    await runMain(failing(new HackshError("gone", { kind: "pipe", reason: "write-error" })), {
      argv: [],
      printer: silent,
      exitCodes: { pipe: 2 },
    });
    expect(exit).toHaveBeenCalledExactlyOnceWith(2);
  });

  it.each<[string, unknown]>([
    ["a non-object", 1],
    ["null", null],
    ["an array", []],
    ["an unknown key", { usgae: 1 }],
    ["an out-of-range value", { usage: 256 }],
    ["a negative value", { usage: -1 }],
    ["a non-integer value", { pipe: 1.5 }],
    ["a non-number value", { error: "1" }],
  ])("rejects %s with TypeError before running", async (_, exitCodes) => {
    const run = vi.fn();
    const onError = vi.fn();
    const print = vi.fn();
    const command = defineCommand({ name: "tool", run });
    const options = { printer: { print }, onError, exitCodes: exitCodes as ExitCodeOverrides };
    await expect(runCommand(command, [], options)).rejects.toBeInstanceOf(TypeError);
    const exit = vi.spyOn(process, "exit").mockImplementation((() => undefined) as never);
    await expect(runMain(command, { argv: [], ...options })).rejects.toBeInstanceOf(TypeError);
    expect(exit).not.toHaveBeenCalled();
    expect(run).not.toHaveBeenCalled();
    expect(onError).not.toHaveBeenCalled();
    expect(print).not.toHaveBeenCalled();
  });

  it("accepts exitCodes in runTestCommand", async () => {
    const result = await runTestCommand(
      failing(new HackshError("x", { kind: "pipe", reason: "closed" })),
      [],
      {
        exitCodes: { pipe: 6 },
      },
    );
    expect(result.exitCode).toBe(6);
  });

  it("does not mutate reused or frozen usage detail objects when attaching routes", async () => {
    const sharedUsage = { kind: "usage" } as const;
    const frozenUsage = Object.freeze({ kind: "usage" as const });
    const root = defineCommand({
      name: "tool",
      subCommands: {
        alpha: defineCommand({
          description: "alpha command",
          run() {
            throw new HackshError("bad alpha", sharedUsage);
          },
        }),
        beta: defineCommand({
          description: "beta command",
          run() {
            throw new HackshError("bad beta", sharedUsage);
          },
        }),
        gamma: defineCommand({
          description: "gamma command",
          run() {
            throw new HackshError("bad gamma", frozenUsage);
          },
        }),
      },
    });

    const alphaResult = await runTestCommand(root, ["alpha"]);
    expect(alphaResult.exitCode).toBe(2);
    expect(sharedUsage).toEqual({ kind: "usage" });
    expect("route" in sharedUsage).toBe(false);

    const betaResult = await runTestCommand(root, ["beta"]);
    expect(betaResult.exitCode).toBe(2);
    const betaUsage = betaResult.events.find((e) => e.type === "usage");
    expect(betaUsage?.type === "usage" ? betaUsage.usage.synopsis : undefined).toContain(
      "tool beta",
    );

    const gammaResult = await runTestCommand(root, ["gamma"]);
    expect(gammaResult.exitCode).toBe(2);
    const gammaUsage = gammaResult.events.find((e) => e.type === "usage");
    expect(gammaUsage?.type === "usage" ? gammaUsage.usage.synopsis : undefined).toContain(
      "tool gamma",
    );
  });
});

describe("selectPrinter", () => {
  it("rejects combining printer and selectPrinter or a non-function selectPrinter with TypeError before running", async () => {
    const run = vi.fn();
    const onError = vi.fn();
    const print = vi.fn();
    const command = defineCommand({ name: "tool", run });
    const exit = vi.spyOn(process, "exit").mockImplementation((() => undefined) as never);

    const invalidCases = [
      { printer: { print }, selectPrinter: () => undefined },
      { selectPrinter: null },
      { selectPrinter: 123 },
      { selectPrinter: {} },
    ];
    for (const bad of invalidCases) {
      await expect(
        runCommand(command, [], { onError, ...(bad as Record<string, unknown>) }),
      ).rejects.toBeInstanceOf(TypeError);
      await expect(
        runMain(command, { argv: [], onError, ...(bad as Record<string, unknown>) }),
      ).rejects.toBeInstanceOf(TypeError);
    }
    expect(exit).not.toHaveBeenCalled();
    expect(run).not.toHaveBeenCalled();
    expect(onError).not.toHaveBeenCalled();
    expect(print).not.toHaveBeenCalled();
  });

  it("never calls selectPrinter for help, version, routing failures, or validation failures", async () => {
    const root = defineCommand({
      name: "tool",
      version: "1.0.0",
      args: z.object({ count: z.coerce.number().default(1) }),
      subCommands: {
        sub: defineCommand({
          args: z.object({ name: z.string() }),
          run() {},
        }),
      },
    });
    const selectPrinter = vi.fn(() => undefined);
    const stdout = { isTTY: false, write: () => undefined };
    const stderr = { isTTY: false, write: () => undefined };

    await expect(runCommand(root, ["--help"], { selectPrinter, stdout, stderr })).resolves.toBe(0);
    await expect(
      runCommand(root, ["sub", "--help"], { selectPrinter, stdout, stderr }),
    ).resolves.toBe(0);
    await expect(runCommand(root, ["--version"], { selectPrinter, stdout, stderr })).resolves.toBe(
      0,
    );
    await expect(runCommand(root, ["unknown"], { selectPrinter, stdout, stderr })).resolves.toBe(2);
    await expect(runCommand(root, [], { selectPrinter, stdout, stderr })).resolves.toBe(2);
    await expect(
      runCommand(root, ["--count", "nope", "sub", "--name", "ok"], {
        selectPrinter,
        stdout,
        stderr,
      }),
    ).resolves.toBe(2);
    await expect(runCommand(root, ["sub"], { selectPrinter, stdout, stderr })).resolves.toBe(2);

    expect(selectPrinter).not.toHaveBeenCalled();
  });

  it("calls selectPrinter once with validated rootArgs (without positionals) and terminal mode, and switches primary with logLevel applied", async () => {
    const root = defineCommand({
      name: "tool",
      args: z.object({
        positionals: z.tuple([z.string()]).optional(),
        custom: z.boolean().default(false),
      }),
      subCommands: {
        emit: defineCommand({
          run({ logger, output }) {
            logger.debug("debug hidden");
            logger.info("info shown");
            output.println("hello");
          },
        }),
      },
    });
    const events: PrintEvent[] = [];
    const customPrinter: Printer = { print: (event) => void events.push(event) };
    const selectPrinter = vi.fn(({ rootArgs, mode }) => {
      expect(rootArgs).toEqual({ custom: true });
      expect("positionals" in rootArgs).toBe(false);
      expect(mode).toMatchObject({ interactive: false });
      return rootArgs.custom ? customPrinter : undefined;
    });
    const stdoutChunks: string[] = [];
    const stderrChunks: string[] = [];
    const stdout = { isTTY: false, write: (chunk: string) => void stdoutChunks.push(chunk) };
    const stderr = { isTTY: false, write: (chunk: string) => void stderrChunks.push(chunk) };

    await expect(
      runCommand(root, ["--custom", "emit"], { selectPrinter, stdout, stderr }),
    ).resolves.toBe(0);
    expect(selectPrinter).toHaveBeenCalledTimes(1);
    expect(stdoutChunks).toEqual([]);
    expect(stderrChunks).toEqual([]);
    expect(events).toEqual([
      expect.objectContaining({
        type: "log",
        record: expect.objectContaining({ level: "info", message: "info shown" }),
      }),
      { type: "output", kind: "text", text: "hello\n" },
    ]);
  });

  it("keeps automatic output when selectPrinter returns undefined", async () => {
    const root = defineCommand({
      name: "tool",
      args: z.object({ custom: z.boolean().default(false) }),
      run({ output }) {
        output.println("auto-output");
      },
    });
    const selectPrinter = vi.fn(() => undefined);
    const stdoutChunks: string[] = [];
    const stderrChunks: string[] = [];
    const stdout = { isTTY: false, write: (chunk: string) => void stdoutChunks.push(chunk) };
    const stderr = { isTTY: false, write: (chunk: string) => void stderrChunks.push(chunk) };

    await expect(runCommand(root, [], { selectPrinter, stdout, stderr })).resolves.toBe(0);
    expect(selectPrinter).toHaveBeenCalledTimes(1);
    expect(stdoutChunks.join("")).toBe("auto-output\n");
    expect(stderrChunks).toEqual([]);
  });

  it("routes HackshError and unexpected errors thrown by selectPrinter through existing error paths without re-selecting", async () => {
    const run = vi.fn();
    const root = defineCommand({ name: "tool", run });
    const stdout = { isTTY: false, write: () => undefined };
    const stderrChunks: string[] = [];
    const stderr = { isTTY: false, write: (chunk: string) => void stderrChunks.push(chunk) };

    const hackshSelector = vi.fn(() => {
      throw new HackshError("bad printer choice", { kind: "error" });
    });
    const onError = vi.fn();
    await expect(
      runCommand(root, [], { selectPrinter: hackshSelector, onError, stdout, stderr }),
    ).resolves.toBe(1);
    expect(hackshSelector).toHaveBeenCalledTimes(1);
    expect(onError).toHaveBeenCalledExactlyOnceWith(expect.any(HackshError));
    expect(run).not.toHaveBeenCalled();

    const boom = new Error("selector exploded");
    const boomSelector = vi.fn(() => {
      throw boom;
    });
    await expect(
      runCommand(root, [], { selectPrinter: boomSelector, onError, stdout, stderr }),
    ).rejects.toBe(boom);
    expect(boomSelector).toHaveBeenCalledTimes(1);
    expect(onError).toHaveBeenCalledTimes(1);

    const exit = vi.spyOn(process, "exit").mockImplementation((() => undefined) as never);
    const mainSelector = vi.fn(() => {
      throw boom;
    });
    await runMain(root, {
      argv: [],
      selectPrinter: mainSelector,
      stdout,
      stderr,
      env: { NO_COLOR: "1" },
    });
    expect(mainSelector).toHaveBeenCalledTimes(1);
    expect(exit).toHaveBeenCalledExactlyOnceWith(1);
    expect(stderrChunks.join("")).toContain("selector exploded");
  });

  it("writes each log record once to file logs when selectPrinter switches the primary printer", async () => {
    const dir = await mkdtemp(join(tmpdir(), "hacksh-select-printer-"));
    const logFile = join(dir, "run.jsonl");
    try {
      const root = defineCommand({
        name: "tool",
        args: z.object({ custom: z.boolean().default(false) }),
        run({ logger }) {
          logger.debug("debug line");
          logger.info("info line");
        },
      });
      const events: PrintEvent[] = [];
      const customPrinter: Printer = { print: (event) => void events.push(event) };

      await expect(
        runCommand(root, ["--custom"], {
          log: { file: logFile, format: "jsonl", level: "debug" },
          logLevel: "info",
          selectPrinter: ({ rootArgs }) => (rootArgs.custom ? customPrinter : undefined),
        }),
      ).resolves.toBe(0);

      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({
        type: "log",
        record: { level: "info", message: "info line" },
      });

      const fileLines = (await readFile(logFile, "utf8"))
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as { level: string; message: string });
      expect(fileLines.map((record) => `${record.level}:${record.message}`)).toEqual([
        "debug:debug line",
        "info:info line",
      ]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
