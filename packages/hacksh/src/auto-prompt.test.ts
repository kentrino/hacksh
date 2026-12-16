import { describe, expect, it } from "vite-plus/test";
import { z } from "zod";
import { defineCommand, runCommand, type Prompter } from "./index.ts";
import { createStubPrompter, createStubStdin } from "./testing.ts";

function ttyIo(overrides?: { stdin?: boolean; stdout?: boolean; stderr?: boolean }) {
  return {
    stdin: createStubStdin("", { isTTY: overrides?.stdin ?? true }),
    stdout: { isTTY: overrides?.stdout ?? true, write() {} },
    stderr: { isTTY: overrides?.stderr ?? true, write() {} },
    env: {} as Record<string, string | undefined>,
  };
}

function buildWorktreeCli(onRun: (name: string, args: unknown) => void) {
  return defineCommand({
    name: "worktree",
    version: "1.2.3",
    subCommands: {
      list: defineCommand({
        description: "List worktrees",
        run() {
          onRun("list", {});
        },
      }),
      new: defineCommand({
        description: "Create a worktree",
        args: z.object({
          name: z
            .string()
            .min(1)
            .meta({ title: "Branch name", valueName: "name", description: "Set the branch name" }),
          base: z
            .string()
            .default("HEAD")
            .meta({ valueName: "ref", description: "Start from this ref" }),
          open: z.boolean().default(false).meta({ description: "Open in your editor" }),
        }),
        run({ args }) {
          onRun("new", args);
        },
      }),
      "secret-sub": defineCommand({
        hidden: true,
        description: "Hidden command",
        run() {
          onRun("secret-sub", {});
        },
      }),
    },
  });
}

describe("autoPrompt", () => {
  it("validates autoPrompt option type on defineCommand", () => {
    expect(() =>
      defineCommand({
        name: "bad",
        autoPrompt: "yes" as unknown as boolean,
      }),
    ).toThrow(TypeError);
  });

  it("picks a visible subcommand and prompts for required and selected optional args", async () => {
    const ran: { name: string; args: unknown }[] = [];
    const cli = buildWorktreeCli((name, args) => ran.push({ name, args }));
    const prompt = createStubPrompter([
      { kind: "select", value: "new" },
      { kind: "text", value: "feature" },
      { kind: "multiselect", value: ["opt:base", "opt:open"] },
      { kind: "text", value: "main" },
    ]);

    const exitCode = await runCommand(cli, [], { ...ttyIo(), prompt });
    expect(exitCode).toBe(0);
    expect(ran).toEqual([{ name: "new", args: { name: "feature", base: "main", open: true } }]);

    expect(prompt.calls[0]?.kind).toBe("select");
    if (prompt.calls[0]?.kind === "select") {
      expect(prompt.calls[0].options.message).toBe("Select a subcommand");
      expect(prompt.calls[0].options.options.map((o) => o.value)).toEqual(["list", "new"]);
      expect(prompt.calls[0].options.options[1]?.details?.[0]).toContain("Example");
    }
    expect(prompt.calls[1]).toMatchObject({ kind: "text", options: { message: "Branch name" } });
    expect(prompt.calls[2]).toMatchObject({
      kind: "multiselect",
      options: { message: "Configure options", initialValues: [] },
    });
  });

  it("does not start auto-prompt when partial CLI args are passed", async () => {
    const ran: unknown[] = [];
    const cli = buildWorktreeCli((name, args) => ran.push({ name, args }));
    const prompt = createStubPrompter([]);
    const exitCode = await runCommand(cli, ["new", "--open"], { ...ttyIo(), prompt });
    expect(exitCode).toBe(2);
    expect(ran).toEqual([]);
    expect(prompt.calls).toEqual([]);
  });

  it("respects autoPrompt inheritance and per-command overrides", async () => {
    const ran: unknown[] = [];
    const cli = defineCommand({
      name: "app",
      autoPrompt: false,
      subCommands: {
        inherited: defineCommand({
          args: z.object({ name: z.string() }),
          run({ args }) {
            ran.push({ cmd: "inherited", args });
          },
        }),
        reenabled: defineCommand({
          autoPrompt: true,
          args: z.object({ name: z.string() }),
          run({ args }) {
            ran.push({ cmd: "reenabled", args });
          },
        }),
      },
    });

    // Root has autoPrompt: false -> no subcommand picker
    const rootPrompt = createStubPrompter([]);
    expect(await runCommand(cli, [], { ...ttyIo(), prompt: rootPrompt })).toBe(2);
    expect(rootPrompt.calls).toEqual([]);

    // Child inherits false -> no arg prompt
    const inheritedPrompt = createStubPrompter([]);
    expect(await runCommand(cli, ["inherited"], { ...ttyIo(), prompt: inheritedPrompt })).toBe(2);
    expect(inheritedPrompt.calls).toEqual([]);

    // Child overrides to true -> prompts
    const childPrompt = createStubPrompter([{ kind: "text", value: "ok" }]);
    expect(await runCommand(cli, ["reenabled"], { ...ttyIo(), prompt: childPrompt })).toBe(0);
    expect(ran).toEqual([{ cmd: "reenabled", args: { name: "ok" } }]);
  });

  it("does not start auto-prompt under CI or when any of stdin/stdout/stderr is not a TTY", async () => {
    const cli = buildWorktreeCli(() => {});

    for (const caseConfig of [
      { ...ttyIo(), env: { CI: "1" } },
      ttyIo({ stdin: false }),
      ttyIo({ stdout: false }),
      ttyIo({ stderr: false }),
    ]) {
      const prompt = createStubPrompter([]);
      expect(await runCommand(cli, [], { ...caseConfig, prompt })).toBe(2);
      expect(prompt.calls).toEqual([]);
    }

    // Empty CI allows auto-prompt
    const prompt = createStubPrompter([{ kind: "select", value: "list" }]);
    expect(await runCommand(cli, [], { ...ttyIo(), env: { CI: "" }, prompt })).toBe(0);
    expect(prompt.calls).toHaveLength(1);
  });

  it("always prioritizes --help and --version over auto-prompt", async () => {
    const cli = buildWorktreeCli(() => {});
    const prompt = createStubPrompter([]);

    expect(await runCommand(cli, ["--help"], { ...ttyIo(), prompt })).toBe(0);
    expect(await runCommand(cli, ["--version"], { ...ttyIo(), prompt })).toBe(0);
    expect(await runCommand(cli, ["new", "--help"], { ...ttyIo(), prompt })).toBe(0);
    expect(prompt.calls).toEqual([]);
  });

  it("respects env > config > default precedence, preserves unchanged values, and allows overriding and unchecking true booleans", async () => {
    const ran: unknown[] = [];
    const cli = defineCommand({
      name: "deploy",
      args: z.object({
        target: z.string(),
        region: z.string().default("us-east-1"),
        dryRun: z.boolean().default(false),
        confirm: z.boolean().default(true),
      }),
      run({ args }) {
        ran.push(args);
      },
    });

    // Env resolves required `target` and sets `dryRun=true`; config sets `region="eu-west-1"`.
    // User unchecks `dryRun` (overriding env true -> false), keeps `confirm` checked (unchanged),
    // and leaves `region` unselected (preserving config "eu-west-1").
    const prompt = createStubPrompter([{ kind: "multiselect", value: ["opt:confirm"] }]);
    const exitCode = await runCommand(cli, [], {
      ...ttyIo(),
      env: { DEPLOY_TARGET: "prod", DEPLOY_DRY_RUN: "true" },
      config: {
        layers: [{ scope: "project", file: "deploy.json", data: { region: "eu-west-1" } }],
      },
      prompt,
    });

    expect(exitCode).toBe(0);
    expect(ran).toEqual([{ target: "prod", region: "eu-west-1", dryRun: false, confirm: true }]);
    expect(prompt.calls).toHaveLength(1);
    if (prompt.calls[0]?.kind === "multiselect") {
      expect(prompt.calls[0].options.initialValues).toEqual(["opt:dryRun", "opt:confirm"]);
      expect(prompt.calls[0].options.options[0]?.hint).toContain("(eu-west-1)");
      expect(prompt.calls[0].options.options[1]?.hint).toContain("(true)");
    }
  });

  it("falls back to normal validation when an existing env or config value is invalid", async () => {
    const ran: unknown[] = [];
    const cli = defineCommand({
      name: "app",
      args: z.object({
        name: z.string(),
        port: z.coerce.number().int().min(1).optional(),
      }),
      run({ args }) {
        ran.push(args);
      },
    });

    const prompt = createStubPrompter([]);
    const exitCode = await runCommand(cli, [], {
      ...ttyIo(),
      env: { APP_PORT: "not-a-number" },
      prompt,
    });
    expect(exitCode).toBe(2);
    expect(ran).toEqual([]);
    expect(prompt.calls).toEqual([]);
  });

  it("handles enum, number, required boolean, and preserves positional slots without shifting", async () => {
    const ran: unknown[] = [];
    const cli = defineCommand({
      name: "copy",
      args: z.object({
        positionals: z.tuple([
          z.string().meta({ title: "Source" }),
          z.string().optional().meta({ title: "Middle" }),
          z.string().optional().meta({ title: "Destination" }),
        ]),
        retries: z.coerce.number().int().min(1),
        mode: z.enum(["fast", "safe"]),
        force: z.boolean(),
      }),
      run({ args }) {
        ran.push(args);
      },
    });

    const prompt = createStubPrompter([
      { kind: "text", value: "a.txt" },
      { kind: "text", value: "3" },
      { kind: "select", value: "safe" },
      { kind: "confirm", value: true },
      // Select only Destination (pos:2), leaving Middle (pos:1) unselected!
      { kind: "multiselect", value: ["pos:2"] },
      { kind: "text", value: "b.txt" },
    ]);

    const exitCode = await runCommand(cli, [], { ...ttyIo(), prompt });
    expect(exitCode).toBe(0);
    expect(ran).toEqual([
      {
        positionals: ["a.txt", undefined, "b.txt"],
        retries: 3,
        mode: "safe",
        force: true,
      },
    ]);
  });

  it("handles secret strings only via prompt.password and excludes non-string or unavailable secrets", async () => {
    const ran: unknown[] = [];
    const cli = defineCommand({
      name: "auth",
      args: z.object({
        token: z.string().min(4).meta({ title: "API Token", secret: true }),
        backup: z
          .string()
          .default("hidden-default")
          .meta({ secret: true, description: "Backup token" }),
      }),
      run({ args }) {
        ran.push(args);
      },
    });

    const prompt = createStubPrompter([
      { kind: "password", value: "abcd1234" },
      { kind: "multiselect", value: [] },
    ]);
    expect(await runCommand(cli, [], { ...ttyIo(), prompt })).toBe(0);
    expect(ran).toEqual([{ token: "abcd1234", backup: "hidden-default" }]);
    if (prompt.calls[1]?.kind === "multiselect") {
      // Must NOT show secret default value in parentheses!
      expect(prompt.calls[1].options.options[0]?.hint).toBe("Backup token");
      expect(prompt.calls[1].options.options[0]?.hint).not.toContain("hidden-default");
    }

    // When prompt.password is unavailable, must NOT fall back to prompt.text; must fail validation.
    let textCalled = false;
    const noPasswordPrompter = {
      select: async () => "",
      multiselect: async () => [],
      autocomplete: async () => "",
      confirm: async () => false,
      text: async () => {
        textCalled = true;
        return "leaked";
      },
    } as unknown as Prompter;
    expect(await runCommand(cli, [], { ...ttyIo(), prompt: noPasswordPrompter })).toBe(2);
    expect(textCalled).toBe(false);

    // Required non-string secret falls back to normal validation without prompting.
    const secretNumCli = defineCommand({
      name: "pin",
      args: z.object({
        pin: z.coerce.number().meta({ secret: true }),
      }),
      run() {},
    });
    const pinPrompt = createStubPrompter([]);
    expect(await runCommand(secretNumCli, [], { ...ttyIo(), prompt: pinPrompt })).toBe(2);
    expect(pinPrompt.calls).toEqual([]);
  });

  it("falls back to normal validation when an unresolved required arg is unsupported (array / ambiguous union)", async () => {
    const arrayCli = defineCommand({
      name: "tags",
      args: z.object({
        tag: z.array(z.string()),
      }),
      run() {},
    });
    const unionCli = defineCommand({
      name: "mix",
      args: z.object({
        value: z.union([z.string(), z.number()]),
      }),
      run() {},
    });

    const p1 = createStubPrompter([]);
    expect(await runCommand(arrayCli, [], { ...ttyIo(), prompt: p1 })).toBe(2);
    expect(p1.calls).toEqual([]);

    const p2 = createStubPrompter([]);
    expect(await runCommand(unionCli, [], { ...ttyIo(), prompt: p2 })).toBe(2);
    expect(p2.calls).toEqual([]);
  });
});
