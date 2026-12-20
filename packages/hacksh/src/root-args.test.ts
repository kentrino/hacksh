import { describe, expect, expectTypeOf, it, vi } from "vite-plus/test";
import { z } from "zod";
import type { CommandDef, RootCommandDef } from "./command.ts";
import { getUsageCommand, setUsageCommand } from "./errors.ts";
import {
  defineCommand,
  defineCommandWith,
  describeCommandTree,
  explainCommand,
  HackshError,
  renderUsage,
  runCommand,
  runMain,
  summarizeUsage,
  type UsageOptionSummary,
} from "./index.ts";
import type { PrintEvent } from "./printer-api.ts";
import { runTestCommand } from "./testing.ts";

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

const repoSchema = z.object({ repo: z.string() });

describe("root args", () => {
  it("passes root named options to every command", async () => {
    const seen: unknown[] = [];
    const create = defineCommand({
      args: z.object({ name: z.string() }),
      rootArgs: z.object({ repo: z.string().optional() }),
      run({ args, rootArgs }) {
        expectTypeOf(args).toEqualTypeOf<{ name: string }>();
        expectTypeOf(rootArgs).toEqualTypeOf<{ repo?: string }>();
        seen.push(rootArgs);
        expect(args).toEqual({ name: "demo" });
      },
    });
    const root = defineCommand({
      name: "mycli",
      args: z.object({ repo: z.string().optional() }),
      subCommands: { create },
      run({ rootArgs }) {
        expectTypeOf(rootArgs).toEqualTypeOf<unknown>();
        seen.push(rootArgs);
      },
    });

    await expect(runCommand(root, [])).resolves.toBe(0);
    await expect(runCommand(root, ["--repo", "a", "create", "--name", "demo"])).resolves.toBe(0);
    expect(seen).toEqual([{}, { repo: "a" }]);
  });

  it("gives an omitted rootArgs the parsed object at runtime", async () => {
    let seen: unknown;
    const child = defineCommand({
      run({ rootArgs }) {
        expectTypeOf(rootArgs).toEqualTypeOf<unknown>();
        seen = rootArgs;
      },
    });
    const root = defineCommand({ name: "command", args: repoSchema, subCommands: { child } });
    await expect(runCommand(root, ["child", "--repo", "app"])).resolves.toBe(0);
    expect(seen).toEqual({ repo: "app" });
  });

  it("omits positional arguments from rootArgs", async () => {
    let seen: unknown;
    const root = defineCommand({
      name: "command",
      args: z.object({
        repo: z.string(),
        positionals: z.tuple([z.string()]),
      }),
      run({ args, rootArgs }) {
        seen = { args, rootArgs };
      },
    });
    await expect(runCommand(root, ["file", "--repo", "app"])).resolves.toBe(0);
    expect(seen).toEqual({
      args: { repo: "app", positionals: ["file"] },
      rootArgs: { repo: "app" },
    });
  });

  it("parses a root option once when a child names the same schema", async () => {
    let seen: unknown;
    const schema = z.object({
      repo: z.string().transform((value) => {
        if (value.startsWith("ok:")) throw new Error("parsed twice");
        return `ok:${value}`;
      }),
    });
    const child = defineCommand({
      rootArgs: schema,
      run({ rootArgs }) {
        seen = rootArgs;
      },
    });
    const root = defineCommand({ name: "command", args: schema, subCommands: { child } });
    await expect(runCommand(root, ["child", "--repo", "app"])).resolves.toBe(0);
    expect(seen).toEqual({ repo: "ok:app" });
  });

  it("accepts a root option before the subcommand, after it, or in both places", async () => {
    const seen: unknown[] = [];
    const child = defineCommand({
      run({ rootArgs }) {
        seen.push(rootArgs);
      },
    });
    const root = defineCommand({
      name: "command",
      args: repoSchema,
      subCommands: { create: child },
    });
    await expect(runCommand(root, ["--repo", "before", "create"])).resolves.toBe(0);
    await expect(runCommand(root, ["create", "--repo", "after"])).resolves.toBe(0);
    const both = await runTestCommand(root, ["--repo", "first", "create", "--repo", "second"]);
    expect(both.exitCode).toBe(2);
    expect(both.error).toMatchObject({
      detail: {
        kind: "validation",
        issues: [{ arg: "--repo", reason: "duplicate-option", option: "repo" }],
      },
    });
    expect(seen).toEqual([{ repo: "before" }, { repo: "after" }]);
    expect(seen[0]).not.toBe(seen[1]);
  });

  it("keeps intermediate options off descendants", async () => {
    const seen = vi.fn();
    const leaf = defineCommand({
      args: z.object({ name: z.string() }),
      rootArgs: repoSchema,
      run({ args, rootArgs, rawArgs }) {
        seen(args, rootArgs, rawArgs);
      },
    });
    const mid = defineCommand({
      args: z.object({ branch: z.string().optional() }),
      subCommands: { leaf },
    });
    const root = defineCommand({
      name: "mycli",
      args: repoSchema,
      subCommands: { mid },
    });

    await expect(
      runCommand(root, ["mid", "--branch", "topic", "leaf", "--name", "demo", "--repo", "app"]),
    ).resolves.toBe(0);
    expect(seen).toHaveBeenCalledExactlyOnceWith(
      { name: "demo" },
      { repo: "app" },
      expect.objectContaining({
        argv: ["--name", "demo", "--repo", "app"],
        unknown: [],
        passthrough: [],
      }),
    );

    const rejected = await reported((onError) =>
      runCommand(root, ["mid", "leaf", "--name", "demo", "--repo", "app", "--branch", "topic"], {
        onError,
      }),
    ).then(
      () => undefined,
      (caught: unknown) => caught,
    );
    expect(rejected).toBeInstanceOf(HackshError);
    expect((rejected as HackshError).detail).toMatchObject({
      kind: "validation",
      route: { commandPath: ["mid", "leaf"] },
      issues: [
        { arg: "--branch", reason: "unexpected-argument" },
        { arg: "topic", reason: "unexpected-argument" },
      ],
    });
  });

  it("lets an intermediate command and its child reuse an option name", async () => {
    const seen = vi.fn();
    const root = defineCommand({
      name: "command",
      subCommands: {
        mid: defineCommand({
          args: z.object({ force: z.boolean().default(false) }),
          subCommands: {
            leaf: defineCommand({
              args: z.object({ force: z.boolean().default(false) }),
              run({ args, rootArgs }) {
                seen(args, rootArgs);
              },
            }),
          },
        }),
      },
    });
    await expect(runCommand(root, ["mid", "--force", "leaf", "--force"])).resolves.toBe(0);
    expect(seen).toHaveBeenCalledExactlyOnceWith({ force: true }, {});
  });

  it("leaves a descendant option on the command that has not selected that child", async () => {
    const root = defineCommand({
      name: "command",
      args: z.object({ repo: z.string().optional() }),
      subCommands: {
        create: defineCommand({
          args: z.object({ name: z.string() }),
          run() {},
        }),
      },
    });
    const error = await reported((onError) =>
      runCommand(root, ["--name", "create"], { onError }),
    ).then(
      () => undefined,
      (caught: unknown) => caught,
    );
    expect(error).toBeInstanceOf(HackshError);
    expect((error as HackshError).detail).toMatchObject({
      kind: "validation",
      route: { commandPath: [] },
      issues: [{ arg: "--name", reason: "unexpected-argument" }],
    });
  });

  it("accumulates repeatable root options and rejects a repeated JSON object", async () => {
    const seen: unknown[] = [];
    const tags = defineCommand({
      name: "command",
      args: z.object({ tag: z.array(z.string()).optional() }),
      subCommands: {
        create: defineCommand({
          run({ rootArgs }) {
            seen.push(rootArgs);
          },
        }),
      },
    });
    await expect(runCommand(tags, ["--tag", "a", "create", "--tag", "b"])).resolves.toBe(0);
    expect(seen).toEqual([{ tag: ["a", "b"] }]);

    const meta = defineCommand({
      name: "command",
      args: z.object({ meta: z.record(z.string(), z.string()) }),
      subCommands: { create: defineCommand({ run() {} }) },
    });
    await expect(runCommand(meta, ["create", "--meta", '{"a":"b"}'])).resolves.toBe(0);
    const duplicate = await reported((onError) =>
      runCommand(meta, ["--meta", "{}", "create", "--meta", "{}"], { onError }),
    ).then(
      () => undefined,
      (caught: unknown) => caught,
    );
    expect(duplicate).toBeInstanceOf(HackshError);
    expect((duplicate as HackshError).detail).toMatchObject({
      kind: "validation",
      route: { commandPath: [] },
      issues: [{ option: "meta", reason: "duplicate-option" }],
    });
  });

  it("uses the owning command env name whether the option is written before or after the subcommand", async () => {
    const seen: unknown[] = [];
    const root = defineCommand({
      name: "mycli",
      args: z.object({
        repo: z.string().default("fallback"),
        verbose: z.boolean().default(false),
      }),
      subCommands: {
        create: defineCommand({
          run({ rootArgs }) {
            seen.push(rootArgs);
          },
        }),
      },
    });
    const env = { MYCLI_REPO: "from-env", MYCLI_CREATE_REPO: "ignored", MYCLI_VERBOSE: "true" };
    await expect(runCommand(root, ["create"], { env })).resolves.toBe(0);
    await expect(runCommand(root, ["create", "--repo", "from-cli"], { env })).resolves.toBe(0);
    await expect(runCommand(root, ["--repo", "before", "create"], { env })).resolves.toBe(0);
    expect(seen).toEqual([
      { repo: "from-env", verbose: true },
      { repo: "from-cli", verbose: true },
      { repo: "before", verbose: true },
    ]);

    const invalid = await reported((onError) =>
      runCommand(root, ["create"], { env: { MYCLI_VERBOSE: "maybe" }, onError }),
    ).then(
      () => undefined,
      (caught: unknown) => caught,
    );
    expect(invalid).toBeInstanceOf(HackshError);
    expect(getUsageCommand(invalid as HackshError)).toBe(root);
    expect((invalid as HackshError).detail).toMatchObject({
      kind: "validation",
      route: { commandPath: [] },
      issues: [{ arg: "MYCLI_VERBOSE", env: "MYCLI_VERBOSE", reason: "invalid-boolean" }],
    });
  });

  it("reports an intermediate env failure on that command's path", async () => {
    const root = defineCommand({
      name: "mycli",
      subCommands: {
        mid: defineCommand({
          args: z.object({ branch: z.enum(["main", "next"]).optional() }),
          subCommands: { leaf: defineCommand({ run() {} }) },
        }),
      },
    });
    const error = await reported((onError) =>
      runCommand(root, ["mid", "leaf"], {
        env: { MYCLI_MID_BRANCH: "topic", MYCLI_MID_LEAF_BRANCH: "nope" },
        onError,
      }),
    ).then(
      () => undefined,
      (caught: unknown) => caught,
    );
    expect(error).toBeInstanceOf(HackshError);
    expect((error as HackshError).detail).toMatchObject({
      kind: "validation",
      route: { commandPath: ["mid"] },
      issues: [{ option: "branch" }],
    });
    expect((error as HackshError).detail).not.toMatchObject({
      route: { commandPath: ["mid", "leaf"] },
    });
  });

  it("stops root option scanning at --", async () => {
    const seen = vi.fn();
    const root = defineCommand({
      name: "command",
      args: z.object({ repo: z.string().default("fallback") }),
      subCommands: {
        create: defineCommand({
          allowUnknownArgs: true,
          run({ rootArgs, rawArgs }) {
            seen(rootArgs, rawArgs.passthrough);
          },
        }),
      },
    });
    await expect(runCommand(root, ["create", "--", "--repo", "hidden"])).resolves.toBe(0);
    expect(seen).toHaveBeenCalledExactlyOnceWith({ repo: "fallback" }, ["--repo", "hidden"]);
  });

  it("treats a root -h alias as that option for descendants", async () => {
    const seen = vi.fn();
    const events: PrintEvent[] = [];
    const printer = {
      print(event: PrintEvent) {
        events.push(event);
      },
    };
    const root = defineCommand({
      name: "mycli",
      args: z.object({
        host: z.boolean().default(false).meta({ alias: "h", description: "Host mode" }),
      }),
      subCommands: {
        create: defineCommand({
          run({ rootArgs }) {
            seen(rootArgs);
          },
        }),
      },
    });
    await expect(runCommand(root, ["create", "-h"], { printer, env: {} })).resolves.toBe(0);
    expect(seen).toHaveBeenCalledExactlyOnceWith({ host: true });
    expect(events).toEqual([]);

    await expect(runCommand(root, ["create", "--help"], { printer, env: {} })).resolves.toBe(0);
    const help = events.find((event) => event.type === "usage");
    expect(help?.type).toBe("usage");
    if (help?.type !== "usage") return;
    expect(help.text).toContain("ROOT OPTIONS");
    expect(help.text).toContain("USAGE mycli create");
    expect(help.text).toContain("--[no-]host");
  });

  it("renders root options after OPTIONS and keeps their env names", async () => {
    const events: PrintEvent[] = [];
    const root = defineCommand({
      name: "mycli",
      args: z.object({
        repo: z.string().optional().meta({ description: "Repository" }),
      }),
      subCommands: {
        mid: defineCommand({
          args: z.object({
            branch: z.string().optional().meta({ description: "Branch" }),
          }),
          subCommands: {
            leaf: defineCommand({
              args: z.object({ force: z.boolean().default(false) }),
              description: "Create",
            }),
          },
        }),
      },
    });
    const printer = {
      print(event: PrintEvent) {
        events.push(event);
      },
    };
    await expect(runCommand(root, ["mid", "leaf", "--help"], { env: {}, printer })).resolves.toBe(
      0,
    );
    const leafHelp = events.find((event) => event.type === "usage");
    expect(leafHelp?.type).toBe("usage");
    if (leafHelp?.type !== "usage") return;
    expect(leafHelp.usage.synopsis).toBe("mycli mid leaf [OPTIONS]");
    expect(leafHelp.text.indexOf("\nOPTIONS\n")).toBeLessThan(
      leafHelp.text.indexOf("\nROOT OPTIONS\n"),
    );
    expect(leafHelp.text).toContain("--[no-]force");
    expect(leafHelp.text).toContain("--repo=<repo>  Repository (Env: MYCLI_REPO)");
    expect(leafHelp.text).not.toContain("--branch");
    expect(leafHelp.usage.rootOptions).toEqual([
      expect.objectContaining({ name: "repo", env: "MYCLI_REPO" }),
    ]);
    expect(leafHelp.usage.options.map((option) => option.name)).toEqual(["force"]);

    events.length = 0;
    await expect(runCommand(root, ["mid", "--help"], { env: {}, printer })).resolves.toBe(0);
    const midHelp = events.find((event) => event.type === "usage");
    expect(midHelp?.type).toBe("usage");
    if (midHelp?.type !== "usage") return;
    expect(midHelp.text).toContain("--branch=<branch>  Branch (Env: MYCLI_MID_BRANCH)");
    expect(midHelp.usage.options.map((option) => option.name)).toEqual(["branch"]);
    expect(midHelp.usage.rootOptions.map((option) => option.name)).toEqual(["repo"]);

    expect(summarizeUsage(root).rootOptions).toEqual([]);
    expect(renderUsage(root)).not.toContain("ROOT OPTIONS");
    const tree = describeCommandTree(root);
    expect(tree).not.toHaveProperty("rootOptions");
    expect(tree.commands[0]).not.toHaveProperty("rootOptions");
    expectTypeOf(summarizeUsage(root).rootOptions).toEqualTypeOf<readonly UsageOptionSummary[]>();
  });

  it.each([undefined, "publish"])(
    "renders routed usage without changing standalone help for a child named %s",
    async (name) => {
      const standalone = vi.fn();
      const deploy = defineCommand({
        ...(name === undefined ? {} : { name }),
        args: z.object({ target: z.string().optional() }),
        run({ command }) {
          standalone(renderUsage(command), summarizeUsage(command));
        },
      });
      const main = defineCommand({
        name: "mycli",
        args: z.object({ repo: z.string().optional() }),
        subCommands: { deploy },
      });
      const text = renderUsage(deploy);
      const summary = summarizeUsage(deploy);
      const options = { commandPath: ["deploy"] } as const;
      const routedText = renderUsage(main, options);
      const routedSummary = summarizeUsage(main, options);

      expect(routedText).toContain("USAGE mycli deploy [OPTIONS]");
      expect(routedText).toContain("ROOT OPTIONS");
      expect(routedText).toContain("(Env: MYCLI_REPO)");
      expect(routedText).toContain("(Env: MYCLI_DEPLOY_TARGET)");
      expect(routedSummary).toMatchObject({
        name: "deploy",
        synopsis: "mycli deploy [OPTIONS]",
        rootOptions: [{ name: "repo", env: "MYCLI_REPO" }],
        options: [{ name: "target", env: "MYCLI_DEPLOY_TARGET" }],
      });
      expect(renderUsage(main, { commandPath: [] })).toBe(renderUsage(main));
      expect(summary.rootOptions).toEqual([]);
      expect(summary.options[0]?.env).toBe(name === undefined ? undefined : "PUBLISH_TARGET");
      expect(text).not.toContain("MYCLI_");

      await expect(runCommand(main, ["deploy"], { env: {} })).resolves.toBe(0);
      expect(standalone).toHaveBeenCalledExactlyOnceWith(text, summary);
      expect(renderUsage(deploy)).toBe(text);
      expect(summarizeUsage(deploy)).toEqual(summary);
    },
  );

  it("gives a handler the routed path and full invocation help", async () => {
    const seen: { path?: readonly string[]; text?: string } = {};
    const deploy = defineCommand({
      description: "Deploy",
      args: z.object({ env: z.string().default("staging") }),
      async run(ctx) {
        expectTypeOf(ctx.commandPath).toEqualTypeOf<readonly string[]>();
        expectTypeOf(ctx.renderUsage()).toEqualTypeOf<string>();
        expectTypeOf(ctx.showUsage()).toEqualTypeOf<Promise<void>>();
        seen.path = ctx.commandPath;
        seen.text = ctx.renderUsage();
        await ctx.showUsage();
      },
    });
    const demo = defineCommand({
      name: "demo",
      description: "Demo",
      args: z.object({ verbose: z.boolean().default(false) }),
      subCommands: { deploy },
      run(ctx) {
        seen.path = ctx.commandPath;
        seen.text = ctx.renderUsage();
      },
    });
    const routed = { commandPath: ["deploy"] } as const;
    const rootResult = await runTestCommand(demo, []);
    expect(rootResult.exitCode).toBe(0);
    expect(seen).toEqual({ path: [], text: renderUsage(demo) });

    const childResult = await runTestCommand(demo, ["deploy"]);
    expect(childResult.exitCode).toBe(0);
    expect(seen.path).toEqual(["deploy"]);
    expect(seen.text).toBe(renderUsage(demo, routed));
    expect(seen.text).toContain("USAGE demo deploy [OPTIONS]");
    expect(seen.text).toContain("ROOT OPTIONS");
    expect(seen.text).toContain("(Env: DEMO_DEPLOY_ENV)");
    expect(seen.text).toContain("(Env: DEMO_VERBOSE=true|false|1|0)");
    expect(childResult.events).toContainEqual({
      type: "usage",
      stream: "stdout",
      text: seen.text,
      usage: summarizeUsage(demo, routed),
    });
  });

  it("prints full invocation help for a usage error thrown by the routed command", async () => {
    const deploy = defineCommand({
      description: "Deploy",
      args: z.object({ env: z.string().default("staging") }),
      run() {
        throw new HackshError("pick a target", { kind: "usage" });
      },
    });
    const demo = defineCommand({
      name: "demo",
      args: z.object({ verbose: z.boolean().default(false) }),
      subCommands: { deploy },
    });
    const routed = { commandPath: ["deploy"] } as const;
    const result = await runTestCommand(demo, ["deploy"]);
    expect(result.exitCode).toBe(2);
    expect(result.error).toBeInstanceOf(HackshError);
    expect(result.error?.message).toBe("pick a target");
    expect(getUsageCommand(result.error!)).toBe(deploy);
    expect(result.error?.detail).toMatchObject({
      kind: "usage",
      route: { commandPath: ["deploy"] },
    });
    expect(result.events).toContainEqual({
      type: "usage",
      stream: "stderr",
      text: renderUsage(demo, routed),
      usage: summarizeUsage(demo, routed),
    });
  });

  it("does not replace a usage error for another command or an explicit path", async () => {
    const other = defineCommand({ name: "other", description: "Other" });
    const foreignError = setUsageCommand(new HackshError("use other", { kind: "usage" }), other);
    const foreign = defineCommand({
      run() {
        throw foreignError;
      },
    });
    const explicit = defineCommand({
      run(ctx) {
        throw setUsageCommand(
          new HackshError("stay here", { kind: "usage", route: { commandPath: [] } }),
          ctx.command,
        );
      },
    });
    const demo = defineCommand({
      name: "demo",
      args: z.object({ verbose: z.boolean().default(false) }),
      subCommands: { foreign, explicit },
    });

    const foreignResult = await runTestCommand(demo, ["foreign"]);
    expect(foreignResult.exitCode).toBe(2);
    expect(foreignResult.error).toBe(foreignError);
    expect(getUsageCommand(foreignError)).toBe(other);
    expect(
      foreignError.detail.kind === "usage" ? foreignError.detail.route : undefined,
    ).toBeUndefined();
    expect(foreignResult.events).toContainEqual({
      type: "usage",
      stream: "stderr",
      text: renderUsage(other),
      usage: summarizeUsage(other),
    });

    const explicitResult = await runTestCommand(demo, ["explicit"]);
    expect(explicitResult.error?.detail).toMatchObject({
      kind: "usage",
      route: { commandPath: [] },
    });
    expect(explicitResult.events).toContainEqual({
      type: "usage",
      stream: "stderr",
      text: renderUsage(explicit),
      usage: summarizeUsage(explicit),
    });
    expect(explicitResult.events).not.toContainEqual(
      expect.objectContaining({ text: renderUsage(demo, { commandPath: ["explicit"] }) }),
    );
  });

  it("reports an explicit command path instead of the running command", async () => {
    const deploy = defineCommand({ description: "Deploy" });
    const child = defineCommand({
      description: "Child",
      run() {
        throw new HackshError("see deploy", { kind: "usage", route: { commandPath: ["deploy"] } });
      },
    });
    const rootCommand = defineCommand({
      description: "Child",
      run() {
        throw new HackshError("see root", {
          kind: "usage",
          route: { commandPath: [], token: "original" },
        });
      },
    });
    const demo = defineCommand({
      name: "demo",
      args: z.object({ verbose: z.boolean().default(false) }),
      subCommands: { deploy, child, root: rootCommand },
    });

    const sibling = await runTestCommand(demo, ["child"]);
    expect(sibling.exitCode).toBe(2);
    expect(sibling.error).toBeInstanceOf(HackshError);
    if (!(sibling.error instanceof HackshError) || sibling.error.detail.kind !== "usage") return;
    expect(getUsageCommand(sibling.error)).toBeUndefined();
    expect(sibling.error.detail.route).toEqual({ commandPath: ["deploy"] });
    expect(sibling.events).toContainEqual(
      expect.objectContaining({
        type: "error",
        error: expect.objectContaining({
          message: "see deploy",
          route: { commandPath: ["deploy"] },
        }),
      }),
    );
    const deployUsage = { commandPath: ["deploy"] } as const;
    expect(sibling.events).toContainEqual({
      type: "usage",
      stream: "stderr",
      text: renderUsage(demo, deployUsage),
      usage: summarizeUsage(demo, deployUsage),
    });
    expect(sibling.events).not.toContainEqual(
      expect.objectContaining({ text: renderUsage(child) }),
    );

    const rootUsage = await runTestCommand(demo, ["root"]);
    expect(rootUsage.error).toBeInstanceOf(HackshError);
    if (!(rootUsage.error instanceof HackshError) || rootUsage.error.detail.kind !== "usage")
      return;
    expect(getUsageCommand(rootUsage.error)).toBeUndefined();
    expect(rootUsage.error.detail.route).toEqual({ commandPath: [], token: "original" });
    const atRoot = { commandPath: [] } as const;
    expect(rootUsage.events).toContainEqual({
      type: "usage",
      stream: "stderr",
      text: renderUsage(demo, atRoot),
      usage: summarizeUsage(demo, atRoot),
    });
    expect(rootUsage.events).not.toContainEqual(
      expect.objectContaining({ text: renderUsage(rootCommand) }),
    );
  });

  it.each([
    [["deploy", "missing"], "Unknown command `missing`"],
    [["deploy", ""], "Command path contains an empty segment"],
    [["constructor"], "Unknown command `constructor`"],
  ] as const)("rejects an invalid usage command path %j", (commandPath, message) => {
    const main = defineCommand({
      name: "mycli",
      subCommands: { deploy: defineCommand({}) },
    });
    expect(() => renderUsage(main, { commandPath })).toThrow(message);
    expect(() => summarizeUsage(main, { commandPath })).toThrow(message);
  });

  it.each([
    [
      ["deploy", "apply"],
      ["deploy", "apply"],
    ],
    [["deploy", "missing"], ["deploy"]],
    [["deploy"], ["deploy"]],
  ])("reports usage for the command at the failed segment of %j", async (argv, commandPath) => {
    const main = defineCommand({
      name: "mycli",
      args: z.object({ repo: z.string().optional() }),
      subCommands: {
        deploy: defineCommand({
          args: z.object({ region: z.string().optional() }),
          subCommands: {
            apply: defineCommand({
              args: z.object({ target: z.string() }),
              run() {},
            }),
          },
        }),
      },
    });
    const options = { commandPath };
    const result = await runTestCommand(main, argv);
    expect(result.exitCode).toBe(2);
    expect(result.events).toContainEqual({
      type: "usage",
      stream: "stderr",
      text: renderUsage(main, options),
      usage: summarizeUsage(main, options),
    });
  });

  it("rejects root option collisions when the tree runs", async () => {
    const long = defineCommand({
      name: "tool",
      args: z.object({ repo: z.string().optional() }),
      subCommands: {
        create: defineCommand({ args: z.object({ repo: z.string().optional() }) }),
      },
    });
    await expect(runCommand(long, ["create"])).rejects.toThrow(
      /Option `--repo` on `create` collides with `--repo` on `tool`/,
    );

    const kebab = defineCommand({
      name: "command",
      args: z.object({ dryRun: z.boolean().default(false) }),
      subCommands: {
        create: defineCommand({ args: z.object({ "dry-run": z.boolean().default(false) }) }),
      },
    });
    await expect(runCommand(kebab, ["create"])).rejects.toThrow(/`--dry-run`/);

    const alias = defineCommand({
      name: "tool",
      args: z.object({ repo: z.string().optional().meta({ alias: "R" }) }),
      subCommands: {
        create: defineCommand({
          args: z.object({ name: z.string().optional().meta({ alias: "R" }) }),
        }),
      },
    });
    await expect(runCommand(alias, ["create"])).rejects.toThrow(
      /Option `-R` on `create` collides with `-R` on `tool`/,
    );

    const mid = defineCommand({
      subCommands: {
        leaf: defineCommand({ args: z.object({ repo: z.string().optional() }) }),
      },
    });
    const nested = defineCommand({
      name: "tool",
      args: z.object({ repo: z.string().optional() }),
      subCommands: { mid },
    });
    await expect(runCommand(nested, ["mid", "leaf"])).rejects.toThrow(
      /Option `--repo` on `mid leaf` collides with `--repo` on `tool`/,
    );

    const siblings = defineCommand({
      name: "command",
      subCommands: {
        add: defineCommand({
          args: z.object({ force: z.boolean().default(false) }),
          run() {},
        }),
        remove: defineCommand({
          args: z.object({ force: z.boolean().default(false) }),
          run() {},
        }),
      },
    });
    await expect(runCommand(siblings, ["add"])).resolves.toBe(0);
    await expect(runCommand(siblings, ["remove", "--force"])).resolves.toBe(0);

    const plain = {
      name: "tool",
      args: z.object({ verbose: z.boolean().default(false) }),
      subCommands: {
        child: {
          args: z.object({ noVerbose: z.string().optional() }),
          run() {},
        },
      },
    };
    await expect(runCommand(plain, ["child"])).rejects.toThrow(
      /Option `--no-verbose` on `child` collides with `--no-verbose` on `tool`/,
    );
  });

  it("rejects a root that declares rootArgs and a descendant key the root does not define", async () => {
    await expect(
      // @ts-expect-error the entry points reject a root that declares rootArgs
      runCommand({ name: "tool", rootArgs: z.object({ repo: z.string() }), run() {} }, []),
    ).rejects.toThrow(/cannot define rootArgs/);

    const defined = defineCommand({
      name: "tool",
      rootArgs: repoSchema,
      run() {},
    });
    await expect(runCommand(defined as unknown as RootCommandDef, [])).rejects.toThrow(
      /cannot define rootArgs/,
    );

    await expect(
      runCommand(
        {
          name: "tool",
          args: repoSchema,
          subCommands: {
            mid: {
              subCommands: {
                leaf: {
                  rootArgs: z.object({ repo: z.string(), missing: z.string() }),
                  run() {},
                },
              },
            },
          },
        },
        ["mid", "leaf", "--repo", "app"],
      ),
    ).rejects.toThrow(
      /Command `mid leaf` rootArgs key `missing` is not defined on the root command/,
    );
  });

  it("validates rootArgs with the args schema rules and ignores its positionals", () => {
    expect(() =>
      defineCommand({
        rootArgs: z.object({ help: z.string() }),
        run() {},
      }),
    ).toThrow(/conflicts with the builtin --help/);
    expect(() =>
      defineCommand({
        rootArgs: z.object({
          repo: z.string().meta({ alias: "r" }),
          name: z.string().meta({ alias: "r" }),
        }),
      }),
    ).toThrow(/Duplicate alias `r`/);
    expect(() =>
      defineCommand({
        rootArgs: z.object({
          repo: z.string(),
          positionals: z.tuple([z.string()]),
        }),
        subCommands: { child: defineCommand({ run() {} }) },
      }),
    ).not.toThrow();
  });

  it("does not mutate the command definition across calls", async () => {
    const seen: unknown[] = [];
    const child = defineCommand({
      run({ rootArgs }) {
        seen.push(rootArgs);
      },
    });
    const root = defineCommand({
      name: "mycli",
      args: repoSchema,
      subCommands: { create: child },
    });
    await expect(runCommand(root, ["create", "--repo", "a"])).resolves.toBe(0);
    await expect(runCommand(root, ["--repo", "b", "create"])).resolves.toBe(0);
    expect(seen).toEqual([{ repo: "a" }, { repo: "b" }]);
    expect(root.subCommands?.create).toBe(child);
    expect(child).not.toHaveProperty("name");
  });

  it("keeps an empty option value given as its own argument", async () => {
    const seen: unknown[] = [];
    const root = defineCommand({
      name: "command",
      args: z.object({ name: z.string(), other: z.string().optional() }),
      run({ args }) {
        seen.push(args);
      },
    });
    await expect(runCommand(root, ["--name", ""])).resolves.toBe(0);
    await expect(runCommand(root, ["--name", "", "--other", "x"])).resolves.toBe(0);
    await expect(runCommand(root, ["--name="])).resolves.toBe(0);
    expect(seen).toEqual([{ name: "" }, { name: "", other: "x" }, { name: "" }]);

    const child = defineCommand({
      args: z.object({ name: z.string() }),
      run({ args, rootArgs }) {
        seen.push({ args, rootArgs });
      },
    });
    const nested = defineCommand({
      name: "command",
      args: repoSchema,
      subCommands: { create: child },
    });
    await expect(runCommand(nested, ["create", "--name", "a", "--repo", ""])).resolves.toBe(0);
    expect(seen[3]).toEqual({ args: { name: "a" }, rootArgs: { repo: "" } });
  });

  it("splits a short cluster across the root and the child", async () => {
    const seen = vi.fn();
    const root = defineCommand({
      name: "command",
      args: z.object({
        verbose: z.boolean().default(false).meta({ alias: "V" }),
      }),
      subCommands: {
        create: defineCommand({
          args: z.object({
            force: z.boolean().default(false).meta({ alias: "f" }),
            extra: z.boolean().default(false).meta({ alias: "x" }),
            label: z.string().optional().meta({ alias: "l" }),
          }),
          run({ args, rootArgs }) {
            seen(args, rootArgs);
          },
        }),
      },
    });
    await expect(runCommand(root, ["create", "-Vf"])).resolves.toBe(0);
    await expect(runCommand(root, ["create", "-Vfx"])).resolves.toBe(0);
    await expect(runCommand(root, ["create", "-Vl", "demo"])).resolves.toBe(0);
    await expect(runCommand(root, ["create", "-Vlinline"])).resolves.toBe(0);
    expect(seen).toHaveBeenNthCalledWith(1, { force: true, extra: false }, { verbose: true });
    expect(seen).toHaveBeenNthCalledWith(2, { force: true, extra: true }, { verbose: true });
    expect(seen).toHaveBeenNthCalledWith(
      3,
      { force: false, extra: false, label: "demo" },
      { verbose: true },
    );
    expect(seen).toHaveBeenNthCalledWith(
      4,
      { force: false, extra: false, label: "inline" },
      { verbose: true },
    );

    const unknownSeen = vi.fn();
    const unknownRoot = defineCommand({
      name: "command",
      allowUnknownArgs: true,
      args: z.object({ verbose: z.boolean().default(false).meta({ alias: "V" }) }),
      subCommands: {
        create: defineCommand({
          args: z.object({ positionals: z.tuple([z.string()]) }),
          run({ args, rootArgs, rawArgs }) {
            unknownSeen(args, rootArgs, rawArgs.unknown);
          },
        }),
      },
    });
    await expect(runCommand(unknownRoot, ["create", "a", "-Vx"])).resolves.toBe(0);
    expect(unknownSeen).toHaveBeenCalledExactlyOnceWith({ positionals: ["a"] }, { verbose: true }, [
      "-x",
    ]);

    const rejected = await reported((onError) =>
      runCommand(root, ["create", "-Vq"], { onError }),
    ).then(
      () => undefined,
      (caught: unknown) => caught,
    );
    expect(rejected).toBeInstanceOf(HackshError);
    expect((rejected as HackshError).detail).toMatchObject({
      kind: "validation",
      route: { commandPath: ["create"] },
      issues: [{ arg: "-q", reason: "unexpected-argument" }],
    });
  });

  it("types rootArgs from the schema for defineCommandWith", async () => {
    const defineApp = defineCommandWith<{ tenant: string }>();
    let seen: unknown;
    const child = defineApp({
      rootArgs: repoSchema,
      run({ data, rootArgs }) {
        expectTypeOf(data.tenant).toEqualTypeOf<string>();
        expectTypeOf(rootArgs).toEqualTypeOf<{ repo: string }>();
        seen = { data, rootArgs };
      },
    });
    const root = defineApp({ name: "command", args: repoSchema, subCommands: { child } });
    await expect(
      runCommand(root, ["child", "--repo", "app"], { data: { tenant: "acme" } }),
    ).resolves.toBe(0);
    expect(seen).toEqual({ data: { tenant: "acme" }, rootArgs: { repo: "app" } });
  });
});

type CommandRoot<T> = T extends CommandDef<any, any, any, infer R> ? R : never;

function acceptedRootArgs(): void {
  const child = defineCommand({
    rootArgs: repoSchema,
    run({ rootArgs }) {
      expectTypeOf(rootArgs).toEqualTypeOf<{ repo: string }>();
    },
  });
  const plain = defineCommand({
    run({ rootArgs }) {
      expectTypeOf(rootArgs).toEqualTypeOf<unknown>();
    },
  });
  const positioned = defineCommand({
    rootArgs: z.object({
      repo: z.string(),
      positionals: z.tuple([z.string()]),
    }),
    run({ rootArgs }) {
      expectTypeOf(rootArgs).toEqualTypeOf<{ repo: string }>();
    },
  });
  const root = defineCommand({
    name: "tool",
    args: repoSchema,
    subCommands: { child, plain, positioned },
  });
  void runCommand(root, []);
  void runMain(root, { argv: [] });
  void runTestCommand(root, []);
  void explainCommand(root, []);

  const leaf = defineCommand({
    rootArgs: repoSchema,
    run({ rootArgs }) {
      expectTypeOf(rootArgs.repo).toEqualTypeOf<string>();
    },
  });
  const mid = defineCommand({
    subCommands: { leaf },
    run({ rootArgs }) {
      expectTypeOf(rootArgs).toEqualTypeOf<unknown>();
    },
  });
  expectTypeOf<CommandRoot<typeof mid>>().toEqualTypeOf<{ repo: string }>();
  const nested = defineCommand({
    name: "tool",
    args: repoSchema,
    subCommands: { mid },
  });
  void runCommand(nested, []);
  void runMain(nested, { argv: [] });
  void runTestCommand(nested, []);

  void runCommand(defineCommand({ name: "tool", subCommands: { plain } }), []);
  void runCommand(
    defineCommand({ name: "tool", args: z.object({ other: z.string() }), subCommands: { plain } }),
    [],
  );

  const defineApp = defineCommandWith<{ tenant: string }>();
  const appChild = defineApp({
    rootArgs: repoSchema,
    run({ data, rootArgs }) {
      expectTypeOf(data.tenant).toEqualTypeOf<string>();
      expectTypeOf(rootArgs).toEqualTypeOf<{ repo: string }>();
    },
  });
  const app = defineApp({
    name: "tool",
    args: repoSchema,
    subCommands: { appChild },
  });
  void runCommand(app, [], { data: { tenant: "acme" } });
  void runMain(app, { argv: [], data: { tenant: "acme" } });
  void runTestCommand(app, [], { data: { tenant: "acme" } });
}

function rejectedRootArgs(): void {
  const needsMissing = defineCommand({
    rootArgs: z.object({ missing: z.string() }),
    run({ rootArgs }) {
      expectTypeOf(rootArgs.missing).toEqualTypeOf<string>();
    },
  });
  const mid = defineCommand({ subCommands: { needsMissing } });
  const missingRoot = defineCommand({
    name: "tool",
    args: repoSchema,
    subCommands: { mid },
  });
  // @ts-expect-error root args do not include missing
  void runCommand(missingRoot, []);
  // @ts-expect-error root args do not include missing
  void runMain(missingRoot, { argv: [] });
  // @ts-expect-error root args do not include missing
  void runTestCommand(missingRoot, []);

  const needsRepo = defineCommand({
    rootArgs: z.object({ repo: z.string() }),
    run() {},
  });
  const optionalRoot = defineCommand({
    name: "tool",
    args: z.object({ repo: z.string().optional() }),
    subCommands: { needsRepo },
  });
  // @ts-expect-error optional repo does not satisfy required repo
  void runCommand(optionalRoot, []);
  // @ts-expect-error optional repo does not satisfy required repo
  void runMain(optionalRoot, { argv: [] });
  // @ts-expect-error optional repo does not satisfy required repo
  void runTestCommand(optionalRoot, []);

  const namedNeedsRepo = defineCommand({
    name: "tool",
    rootArgs: z.object({ repo: z.string() }),
    run() {},
  });
  // @ts-expect-error a command that declares rootArgs is not a root command
  void runCommand(namedNeedsRepo, []);
  // @ts-expect-error a command that declares rootArgs is not a root command
  void runMain(namedNeedsRepo, { argv: [] });
  // @ts-expect-error a command that declares rootArgs is not a root command
  void runTestCommand(namedNeedsRepo, []);
  // @ts-expect-error a command that declares rootArgs is not a root command
  void explainCommand(namedNeedsRepo, []);
}

void acceptedRootArgs;
void rejectedRootArgs;
