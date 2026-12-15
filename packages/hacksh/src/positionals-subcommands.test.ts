import { describe, expect, it, vi } from "vite-plus/test";
import { z } from "zod";
import * as mini from "zod/mini";
import {
  defineCommand,
  describeCommandTree,
  explainCommand,
  HackshError,
  renderUsage,
  runCommand,
  summarizeUsage,
} from "./index.ts";
import { runTestCommand } from "./testing.ts";

function buildUshoCli(onRun: (event: Record<string, unknown>) => void) {
  const rootArgs = z.object({
    cwd: z.string().optional().meta({ description: "Working directory" }),
  });

  const ship = defineCommand({
    description: "Ship a target or manage shipping",
    args: z.object({
      positionals: z.tuple([
        z.string().meta({ title: "TARGET", description: "Target branch or PR" }),
      ]),
      dryRun: z.boolean().default(false).meta({ description: "Preview without pushing" }),
    }),
    rootArgs,
    subCommands: {
      status: defineCommand({
        description: "Show shipping status",
        rootArgs,
        run({ commandPath, rootArgs }) {
          onRun({ cmd: "ship.status", commandPath, rootArgs });
        },
      }),
      answer: defineCommand({
        description: "Answer a pending question",
        args: z.object({
          positionals: z.tuple([
            z.string().meta({ title: "ID" }),
            z.string().meta({ title: "MESSAGE" }),
          ]),
        }),
        rootArgs,
        run({ args, commandPath, rootArgs }) {
          onRun({ cmd: "ship.answer", args, commandPath, rootArgs });
        },
      }),
      config: defineCommand({
        description: "Manage ship configuration",
        subCommands: {
          show: defineCommand({
            description: "Show configuration",
            rootArgs,
            run({ commandPath, rootArgs }) {
              onRun({ cmd: "ship.config.show", commandPath, rootArgs });
            },
          }),
          set: defineCommand({
            description: "Set a configuration value",
            args: z.object({
              positionals: z.tuple([z.string(), z.string()]),
            }),
            rootArgs,
            run({ args, commandPath, rootArgs }) {
              onRun({ cmd: "ship.config.set", args, commandPath, rootArgs });
            },
          }),
        },
      }),
      init: defineCommand({
        description: "Initialize ship settings",
        rootArgs,
        run({ commandPath, rootArgs }) {
          onRun({ cmd: "ship.init", commandPath, rootArgs });
        },
      }),
      internal: defineCommand({
        hidden: true,
        description: "Hidden maintenance command",
        run({ commandPath }) {
          onRun({ cmd: "ship.internal", commandPath });
        },
      }),
    },
    run({ args, commandPath, rootArgs, rawArgs }) {
      onRun({ cmd: "ship", args, commandPath, rootArgs, rawArgs });
    },
  });

  return defineCommand({
    name: "usho",
    args: rootArgs,
    subCommands: { ship },
  });
}

describe("positionals with subCommands", () => {
  it("routes the usho ship hierarchy to positionals and subcommands", async () => {
    const calls: Record<string, unknown>[] = [];
    const usho = buildUshoCli((event) => calls.push(event));

    await expect(runCommand(usho, ["ship", "feat/login"])).resolves.toBe(0);
    await expect(runCommand(usho, ["ship", "status"])).resolves.toBe(0);
    await expect(runCommand(usho, ["ship", "answer", "q-1", "looks good"])).resolves.toBe(0);
    await expect(runCommand(usho, ["ship", "config", "show"])).resolves.toBe(0);
    await expect(runCommand(usho, ["ship", "config", "set", "branch", "main"])).resolves.toBe(0);
    await expect(runCommand(usho, ["ship", "init"])).resolves.toBe(0);

    expect(calls).toEqual([
      {
        cmd: "ship",
        args: { positionals: ["feat/login"], dryRun: false },
        commandPath: ["ship"],
        rootArgs: {},
        rawArgs: { argv: ["feat/login"], unknown: [], passthrough: [] },
      },
      { cmd: "ship.status", commandPath: ["ship", "status"], rootArgs: {} },
      {
        cmd: "ship.answer",
        args: { positionals: ["q-1", "looks good"] },
        commandPath: ["ship", "answer"],
        rootArgs: {},
      },
      { cmd: "ship.config.show", commandPath: ["ship", "config", "show"], rootArgs: {} },
      {
        cmd: "ship.config.set",
        args: { positionals: ["branch", "main"] },
        commandPath: ["ship", "config", "set"],
        rootArgs: {},
      },
      { cmd: "ship.init", commandPath: ["ship", "init"], rootArgs: {} },
    ]);

    const unknown = await runTestCommand(usho, ["ship", "config", "unknown"]);
    expect(unknown.exitCode).toBe(2);
    expect(unknown.error).toBeInstanceOf(HackshError);
    expect(unknown.error?.detail).toMatchObject({
      kind: "usage",
      reason: "unknown-command",
      route: { commandPath: ["ship", "config"], token: "unknown" },
    });
  });

  it("supports root command with required positionals, subCommands, and root options before/after", async () => {
    const calls: unknown[] = [];
    const rootArgs = z.object({
      repo: z.string().optional(),
      positionals: z.tuple([z.string().meta({ title: "TARGET" })]),
    });
    const root = defineCommand({
      name: "tool",
      args: rootArgs,
      subCommands: {
        status: defineCommand({
          rootArgs,
          run({ rootArgs }) {
            calls.push({ cmd: "status", rootArgs });
          },
        }),
      },
      run({ args, rootArgs }) {
        calls.push({ cmd: "root", args, rootArgs });
      },
    });

    await expect(runCommand(root, ["--repo", "a", "my-target"])).resolves.toBe(0);
    await expect(runCommand(root, ["my-target", "--repo", "b"])).resolves.toBe(0);
    await expect(runCommand(root, ["--repo", "c", "status"])).resolves.toBe(0);
    await expect(runCommand(root, ["status", "--repo", "d"])).resolves.toBe(0);

    expect(calls).toEqual([
      { cmd: "root", args: { repo: "a", positionals: ["my-target"] }, rootArgs: { repo: "a" } },
      { cmd: "root", args: { repo: "b", positionals: ["my-target"] }, rootArgs: { repo: "b" } },
      { cmd: "status", rootArgs: { repo: "c" } },
      { cmd: "status", rootArgs: { repo: "d" } },
    ]);
  });

  it("lifts root options and preserves passthrough on intermediate positional fallback and descent", async () => {
    const calls: Record<string, unknown>[] = [];
    const usho = buildUshoCli((event) => calls.push(event));

    await expect(
      runCommand(usho, ["ship", "--cwd", "/before", "feat/a", "--dry-run", "--", "extra"]),
    ).resolves.toBe(0);
    await expect(runCommand(usho, ["ship", "feat/b", "--cwd", "/after"])).resolves.toBe(0);
    await expect(runCommand(usho, ["ship", "--dry-run", "status", "--cwd", "/sub"])).resolves.toBe(
      0,
    );

    expect(calls).toEqual([
      {
        cmd: "ship",
        args: { positionals: ["feat/a"], dryRun: true },
        commandPath: ["ship"],
        rootArgs: { cwd: "/before" },
        rawArgs: {
          argv: ["--cwd", "/before", "feat/a", "--dry-run", "--", "extra"],
          unknown: [],
          passthrough: ["extra"],
        },
      },
      {
        cmd: "ship",
        args: { positionals: ["feat/b"], dryRun: false },
        commandPath: ["ship"],
        rootArgs: { cwd: "/after" },
        rawArgs: { argv: ["feat/b", "--cwd", "/after"], unknown: [], passthrough: [] },
      },
      {
        cmd: "ship.status",
        commandPath: ["ship", "status"],
        rootArgs: { cwd: "/sub" },
      },
    ]);
  });

  it("validates parent named options when descending into a subcommand", async () => {
    const root = defineCommand({
      name: "tool",
      args: z.object({
        repo: z.string(),
        positionals: z.tuple([z.string()]),
      }),
      subCommands: {
        sub: defineCommand({
          run() {},
        }),
      },
    });

    const missing = await runTestCommand(root, ["sub"]);
    expect(missing.exitCode).toBe(2);
    expect(missing.error).toBeInstanceOf(HackshError);
    expect(missing.error?.detail).toMatchObject({
      kind: "validation",
      route: { commandPath: [] },
      issues: [{ arg: "--repo", option: "repo", reason: "missing-argument" }],
    });
  });

  it("handles missing required positional, excess positionals, variadic rest, allowUnknownArgs, and hidden subcommands", async () => {
    const calls: Record<string, unknown>[] = [];
    const usho = buildUshoCli((event) => calls.push(event));

    // Missing required positional
    const missing = await runTestCommand(usho, ["ship"]);
    expect(missing.exitCode).toBe(2);
    expect(missing.error).toBeInstanceOf(HackshError);
    expect(missing.error?.detail).toMatchObject({
      kind: "validation",
      route: { commandPath: ["ship"] },
      issues: [{ arg: "<TARGET>", positional: 1, reason: "missing-argument" }],
    });

    // Excess positional rejected
    const excess = await runTestCommand(usho, ["ship", "one", "two"]);
    expect(excess.exitCode).toBe(2);
    expect(excess.error).toBeInstanceOf(HackshError);
    expect(excess.error?.detail).toMatchObject({
      kind: "validation",
      route: { commandPath: ["ship"] },
      issues: [{ arg: "two", reason: "unexpected-argument" }],
    });

    // Hidden subcommand wins over positional fallback
    await expect(runCommand(usho, ["ship", "internal"])).resolves.toBe(0);
    expect(calls).toEqual([{ cmd: "ship.internal", commandPath: ["ship", "internal"] }]);

    // Variadic rest + allowUnknownArgs
    const seen = vi.fn();
    const variadic = defineCommand({
      name: "wrap",
      allowUnknownArgs: true,
      args: z.object({
        positionals: z.tuple([z.string()], z.string()),
      }),
      subCommands: {
        info: defineCommand({
          run() {
            seen("info");
          },
        }),
      },
      run({ args, rawArgs }) {
        seen("wrap", args.positionals, rawArgs.unknown);
      },
    });

    await expect(runCommand(variadic, ["a", "b", "--extra", "c"])).resolves.toBe(0);
    expect(seen).toHaveBeenLastCalledWith("wrap", ["a", "b", "c"], ["--extra"]);
    await expect(runCommand(variadic, ["info"])).resolves.toBe(0);
    expect(seen).toHaveBeenLastCalledWith("info");
  });

  it("renders help, summarizeUsage, and describeCommandTree for combined commands", async () => {
    const usho = buildUshoCli(() => {});

    const shipSummary = summarizeUsage(usho, { commandPath: ["ship"] });
    expect(shipSummary.synopsis).toBe("usho ship [OPTIONS] <TARGET> | <COMMAND>");
    expect(shipSummary.arguments).toEqual([
      expect.objectContaining({ name: "TARGET", required: true, variadic: false }),
    ]);
    expect(shipSummary.commands.map((c) => c.name)).toEqual(["status", "answer", "config", "init"]);

    const shipHelp = renderUsage(usho, { commandPath: ["ship"] });
    expect(shipHelp).toContain("USAGE usho ship [OPTIONS] <TARGET> | <COMMAND>");
    expect(shipHelp).toContain("\nARGUMENTS\n");
    expect(shipHelp).toContain("\nCOMMANDS\n");

    const helpDirect = await runTestCommand(usho, ["ship", "--help"]);
    expect(helpDirect.exitCode).toBe(0);
    expect(helpDirect.events).toContainEqual(
      expect.objectContaining({ type: "usage", text: shipHelp }),
    );

    const helpAfterPositional = await runTestCommand(usho, ["ship", "foo", "--help"]);
    expect(helpAfterPositional.exitCode).toBe(0);
    expect(helpAfterPositional.events).toContainEqual(
      expect.objectContaining({ type: "usage", text: shipHelp }),
    );

    const helpSubcommand = await runTestCommand(usho, ["ship", "status", "--help"]);
    expect(helpSubcommand.exitCode).toBe(0);
    expect(helpSubcommand.events).toContainEqual(
      expect.objectContaining({
        type: "usage",
        text: renderUsage(usho, { commandPath: ["ship", "status"] }),
      }),
    );

    const tree = describeCommandTree(usho);
    const shipNode = tree.commands[0]!;
    expect(shipNode.name).toBe("ship");
    expect(shipNode.arguments.map((arg) => arg.name)).toEqual(["TARGET"]);
    expect(shipNode.commands.map((child) => child.name)).toEqual([
      "status",
      "answer",
      "config",
      "init",
      "internal",
    ]);
  });

  it("explains positional fallback and subcommand descent without validating parent positionals", async () => {
    const usho = buildUshoCli(() => {});

    const fallback = await explainCommand(usho, ["ship", "feat/x", "--cwd", "/tmp"], { env: {} });
    expect(fallback.ok).toBe(true);
    expect(fallback.commandPath).toEqual(["ship"]);
    expect(fallback.segments).toEqual([
      {
        commandPath: [],
        values: [
          expect.objectContaining({
            name: "cwd",
            kind: "option",
            status: "set",
            value: "/tmp",
          }),
        ],
      },
      {
        commandPath: ["ship"],
        values: [
          expect.objectContaining({
            name: "TARGET",
            kind: "argument",
            status: "set",
            value: "feat/x",
          }),
          expect.objectContaining({
            name: "dry-run",
            kind: "option",
            status: "default",
            value: false,
          }),
        ],
      },
    ]);

    const descent = await explainCommand(usho, ["ship", "status", "--cwd", "/tmp"], { env: {} });
    expect(descent.ok).toBe(true);
    expect(descent.issues).toEqual([]);
    expect(descent.commandPath).toEqual(["ship", "status"]);
    expect(descent.segments[1]).toEqual({
      commandPath: ["ship"],
      values: [
        expect.objectContaining({
          name: "dry-run",
          kind: "option",
          status: "default",
          value: false,
        }),
      ],
    });
  });

  it("supports zod/mini parent with positionals and subCommands", async () => {
    const calls: unknown[] = [];
    const rootSchema = mini.object({
      repo: mini.string(),
      positionals: mini.tuple([mini.string()]),
    });
    const root = defineCommand({
      name: "mini-tool",
      args: rootSchema,
      subCommands: {
        status: defineCommand({
          rootArgs: rootSchema,
          run({ rootArgs }) {
            calls.push({ cmd: "status", rootArgs });
          },
        }),
      },
      run({ args, rootArgs }) {
        calls.push({ cmd: "root", args, rootArgs });
      },
    });

    await expect(runCommand(root, ["my-target", "--repo", "org/repo"])).resolves.toBe(0);
    await expect(runCommand(root, ["status", "--repo", "org/repo"])).resolves.toBe(0);
    expect(calls).toEqual([
      {
        cmd: "root",
        args: { repo: "org/repo", positionals: ["my-target"] },
        rootArgs: { repo: "org/repo" },
      },
      { cmd: "status", rootArgs: { repo: "org/repo" } },
    ]);

    const missing = await runTestCommand(root, ["status"]);
    expect(missing.exitCode).toBe(2);
    expect(missing.error).toBeInstanceOf(HackshError);
    expect(missing.error?.detail).toMatchObject({
      kind: "validation",
      route: { commandPath: [] },
      issues: [{ arg: "--repo", option: "repo", reason: "missing-argument" }],
    });
  });

  it("supports field-level checks/transforms and tuple refinements on hybrid commands", async () => {
    const calls: unknown[] = [];
    const rootSchema = z.object({
      env: z
        .string()
        .default("dev")
        .refine((value) => value !== "forbidden", { message: "forbidden env" })
        .transform((value) => value.toUpperCase()),
      positionals: z
        .tuple([z.string().meta({ title: "TARGET" })])
        .refine(([target]) => target !== "blocked", { message: "blocked target" }),
    });
    const root = defineCommand({
      name: "tool",
      args: rootSchema,
      subCommands: {
        sub: defineCommand({
          rootArgs: rootSchema,
          run({ rootArgs }) {
            calls.push({ cmd: "sub", rootArgs });
          },
        }),
      },
      run({ args, rootArgs }) {
        calls.push({ cmd: "root", args, rootArgs });
      },
    });

    await expect(runCommand(root, ["app", "--env", "prod"])).resolves.toBe(0);
    await expect(runCommand(root, ["sub", "--env", "staging"])).resolves.toBe(0);
    expect(calls).toEqual([
      { cmd: "root", args: { env: "PROD", positionals: ["app"] }, rootArgs: { env: "PROD" } },
      { cmd: "sub", rootArgs: { env: "STAGING" } },
    ]);

    const blockedTarget = await runTestCommand(root, ["blocked"]);
    expect(blockedTarget.exitCode).toBe(2);
    expect(blockedTarget.error).toBeInstanceOf(HackshError);
    expect(blockedTarget.error?.detail).toMatchObject({
      kind: "validation",
      issues: [{ message: "blocked target" }],
    });

    const forbiddenDirect = await runTestCommand(root, ["app", "--env", "forbidden"]);
    expect(forbiddenDirect.exitCode).toBe(2);
    expect(forbiddenDirect.error).toBeInstanceOf(HackshError);
    expect(forbiddenDirect.error?.detail).toMatchObject({
      kind: "validation",
      issues: [{ arg: "--env", option: "env", message: "forbidden env" }],
    });

    const forbiddenDescent = await runTestCommand(root, ["sub", "--env", "forbidden"]);
    expect(forbiddenDescent.exitCode).toBe(2);
    expect(forbiddenDescent.error).toBeInstanceOf(HackshError);
    expect(forbiddenDescent.error?.detail).toMatchObject({
      kind: "validation",
      route: { commandPath: [] },
      issues: [{ arg: "--env", option: "env", message: "forbidden env" }],
    });

    const explained = await explainCommand(root, ["sub", "--env", "staging"], { env: {} });
    expect(explained.ok).toBe(true);
    expect(explained.issues).toEqual([]);
  });

  it("rejects object-level constraints on plain-object and mutated hybrid subcommands at tree validation", async () => {
    const expectedError = new TypeError(
      "A command with both positional arguments and subcommands cannot use object-level schema checks or transforms",
    );

    const plainRefined = defineCommand({
      name: "tool",
      subCommands: {
        mid: {
          args: z
            .object({ env: z.string().default("dev"), positionals: z.tuple([z.string()]) })
            .refine((v) => v.positionals[0] !== "prod"),
          subCommands: { leaf: { run() {} } },
          run() {},
        },
      },
    });
    await expect(runCommand(plainRefined, ["mid", "leaf"])).rejects.toThrow(expectedError);
    await expect(runTestCommand(plainRefined, ["mid", "leaf"])).rejects.toThrow(expectedError);
    await expect(explainCommand(plainRefined, ["mid", "leaf"], { env: {} })).rejects.toThrow(
      expectedError,
    );
    expect(() => describeCommandTree(plainRefined)).toThrow(expectedError);

    const plainTransformed = defineCommand({
      name: "tool",
      subCommands: {
        mid: {
          args: z
            .object({ env: z.string().default("dev"), positionals: z.tuple([z.string()]) })
            .transform((v) => v) as never,
          subCommands: { leaf: { run() {} } },
          run() {},
        },
      },
    });
    await expect(runCommand(plainTransformed, ["mid", "leaf"])).rejects.toThrow(expectedError);

    const subCommands: Record<string, { run(): void }> = {};
    const mutated = defineCommand({
      name: "tool",
      args: z.object({ positionals: z.tuple([z.string()]) }).refine(() => true),
      subCommands,
      run() {},
    });
    subCommands.leaf = { run() {} };
    await expect(runCommand(mutated, ["leaf"])).rejects.toThrow(expectedError);
  });
});
