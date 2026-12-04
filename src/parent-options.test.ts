import { describe, expect, expectTypeOf, it, vi } from "vite-plus/test";
import { z } from "zod";
import {
  defineCommand,
  defineCommandWith,
  describeCommandTree,
  HackshValidationError,
  renderUsage,
  runCommand,
  summarizeUsage,
  type UsageOptionSummary,
} from "./index.ts";
import type { PrintEvent } from "./printer-api.ts";

const repoSchema = z.object({ repo: z.string() });

describe("parent command options", () => {
  it("passes ancestor named options and keeps an empty object at the root", async () => {
    const seen: unknown[] = [];
    const create = defineCommandWith<unknown, { repo?: string }>()({
      args: z.object({ name: z.string() }),
      run({ args, parentArgs }) {
        expectTypeOf(args).toEqualTypeOf<{ name: string }>();
        expectTypeOf(parentArgs).toEqualTypeOf<{ repo?: string }>();
        seen.push(parentArgs);
        expect(args).toEqual({ name: "demo" });
      },
    });
    const root = defineCommand({
      name: "mycli",
      args: z.object({ repo: z.string().optional() }),
      subCommands: { create },
      run({ parentArgs }) {
        expectTypeOf(parentArgs).toEqualTypeOf<unknown>();
        seen.push(parentArgs);
      },
    });

    await expect(runCommand(root, [])).resolves.toBe(0);
    await expect(runCommand(root, ["--repo", "a", "create", "--name", "demo"])).resolves.toBe(0);
    expect(seen).toEqual([{}, { repo: "a" }]);
  });

  it("accepts a parent option before the subcommand, after it, or in both places", async () => {
    const seen: unknown[] = [];
    const child = defineCommand({
      run({ parentArgs }) {
        seen.push(parentArgs);
      },
    });
    const root = defineCommand({
      args: z.object({ repo: z.string() }),
      subCommands: { create: child },
    });
    await expect(runCommand(root, ["--repo", "before", "create"])).resolves.toBe(0);
    await expect(runCommand(root, ["create", "--repo", "after"])).resolves.toBe(0);
    await expect(runCommand(root, ["--repo", "first", "create", "--repo", "second"])).resolves.toBe(
      0,
    );
    expect(seen).toEqual([{ repo: "before" }, { repo: "after" }, { repo: "second" }]);
    expect(seen[0]).not.toBe(seen[1]);
  });

  it("keeps multi-level ancestor options available after the leaf", async () => {
    const seen = vi.fn();
    const leaf = defineCommand({
      args: z.object({ name: z.string() }),
      run({ args, parentArgs, input }) {
        seen(args, parentArgs, input);
      },
    });
    const mid = defineCommand({
      args: z.object({ branch: z.string() }),
      subCommands: { leaf },
    });
    const root = defineCommand({
      name: "mycli",
      args: repoSchema,
      subCommands: { mid },
    });

    await expect(
      runCommand(root, ["mid", "leaf", "--name", "demo", "--repo", "app", "--branch", "topic"]),
    ).resolves.toBe(0);
    expect(seen).toHaveBeenCalledExactlyOnceWith(
      { name: "demo" },
      { repo: "app", branch: "topic" },
      expect.objectContaining({
        argv: ["--name", "demo", "--repo", "app", "--branch", "topic"],
        unknown: [],
        passthrough: [],
      }),
    );

    seen.mockClear();
    await expect(
      runCommand(root, ["mid", "--repo", "lib", "leaf", "--branch", "next", "--name", "demo"]),
    ).resolves.toBe(0);
    expect(seen).toHaveBeenCalledExactlyOnceWith(
      { name: "demo" },
      { repo: "lib", branch: "next" },
      expect.anything(),
    );
  });

  it("leaves a descendant option on the ancestor that has not selected that command", async () => {
    const root = defineCommand({
      args: z.object({ repo: z.string().optional() }),
      subCommands: {
        create: defineCommand({
          args: z.object({ name: z.string() }),
          run() {},
        }),
      },
    });
    const error = await runCommand(root, ["--name", "create"]).then(
      () => undefined,
      (caught: unknown) => caught,
    );
    expect(error).toBeInstanceOf(HackshValidationError);
    expect(error).toMatchObject({
      usage: { commandPath: [] },
      issues: [{ arg: "--name", reason: "unexpected-argument" }],
    });
  });

  it("accumulates repeatable parent options and rejects a repeated JSON object", async () => {
    const seen: unknown[] = [];
    const tags = defineCommand({
      args: z.object({ tag: z.array(z.string()).optional() }),
      subCommands: {
        create: defineCommand({
          run({ parentArgs }) {
            seen.push(parentArgs);
          },
        }),
      },
    });
    await expect(runCommand(tags, ["--tag", "a", "create", "--tag", "b"])).resolves.toBe(0);
    expect(seen).toEqual([{ tag: ["a", "b"] }]);

    const meta = defineCommand({
      args: z.object({ meta: z.record(z.string(), z.string()) }),
      subCommands: { create: defineCommand({ run() {} }) },
    });
    await expect(runCommand(meta, ["create", "--meta", '{"a":"b"}'])).resolves.toBe(0);
    const duplicate = await runCommand(meta, ["--meta", "{}", "create", "--meta", "{}"]).then(
      () => undefined,
      (caught: unknown) => caught,
    );
    expect(duplicate).toBeInstanceOf(HackshValidationError);
    expect(duplicate).toMatchObject({
      usage: { commandPath: [] },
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
          run({ parentArgs }) {
            seen.push(parentArgs);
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

    const invalid = await runCommand(root, ["create"], { env: { MYCLI_VERBOSE: "1" } }).then(
      () => undefined,
      (caught: unknown) => caught,
    );
    expect(invalid).toBeInstanceOf(HackshValidationError);
    expect(invalid).toMatchObject({
      command: root,
      usage: { commandPath: [] },
      issues: [{ arg: "MYCLI_VERBOSE", env: "MYCLI_VERBOSE", reason: "invalid-boolean" }],
    });
  });

  it("reports a nested ancestor env failure on that ancestor's path", async () => {
    const root = defineCommand({
      name: "mycli",
      subCommands: {
        mid: defineCommand({
          args: z.object({ branch: z.enum(["main", "next"]).optional() }),
          subCommands: { leaf: defineCommand({ run() {} }) },
        }),
      },
    });
    const error = await runCommand(root, ["mid", "leaf"], {
      env: { MYCLI_MID_BRANCH: "topic", MYCLI_MID_LEAF_BRANCH: "nope" },
    }).then(
      () => undefined,
      (caught: unknown) => caught,
    );
    expect(error).toBeInstanceOf(HackshValidationError);
    expect(error).toMatchObject({
      usage: { commandPath: ["mid"] },
      issues: [{ option: "branch" }],
    });
    expect(error).not.toMatchObject({ usage: { commandPath: ["mid", "leaf"] } });
  });

  it("stops parent option scanning at --", async () => {
    const seen = vi.fn();
    const root = defineCommand({
      args: z.object({ repo: z.string().default("fallback") }),
      subCommands: {
        create: defineCommand({
          allowUnknownArgs: true,
          run({ parentArgs, input }) {
            seen(parentArgs, input.passthrough);
          },
        }),
      },
    });
    await expect(runCommand(root, ["create", "--", "--repo", "hidden"])).resolves.toBe(0);
    expect(seen).toHaveBeenCalledExactlyOnceWith({ repo: "fallback" }, ["--repo", "hidden"]);
  });

  it("treats an ancestor -h alias as that option for descendants", async () => {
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
          run({ parentArgs }) {
            seen(parentArgs);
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
    expect(help.text).toContain("GLOBAL OPTIONS");
    expect(help.text).toContain("USAGE create");
    expect(help.text).toContain("--[no-]host");
  });

  it("renders inherited options after OPTIONS and keeps their env names", async () => {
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
    await expect(
      runCommand(root, ["mid", "leaf", "--help"], {
        env: {},
        printer: {
          print(event) {
            events.push(event);
          },
        },
      }),
    ).resolves.toBe(0);
    const help = events.find((event) => event.type === "usage");
    expect(help?.type).toBe("usage");
    if (help?.type !== "usage") return;
    expect(help.text.indexOf("\nOPTIONS\n")).toBeLessThan(help.text.indexOf("\nGLOBAL OPTIONS\n"));
    expect(help.text).toContain("--[no-]force");
    expect(help.text).toContain("--repo=<repo>  Repository (Env: MYCLI_REPO)");
    expect(help.text).toContain("--branch=<branch>  Branch (Env: MYCLI_MID_BRANCH)");
    expect(help.usage.globalOptions).toEqual([
      expect.objectContaining({ name: "repo", env: "MYCLI_REPO" }),
      expect.objectContaining({ name: "branch", env: "MYCLI_MID_BRANCH" }),
    ]);
    expect(help.usage.options.map((option) => option.name)).toEqual(["force"]);

    expect(summarizeUsage(root).globalOptions).toEqual([]);
    expect(renderUsage(root)).not.toContain("GLOBAL OPTIONS");
    const tree = describeCommandTree(root);
    expect(tree).not.toHaveProperty("globalOptions");
    expect(tree.commands[0]).not.toHaveProperty("globalOptions");
    expectTypeOf(summarizeUsage(root).globalOptions).toEqualTypeOf<readonly UsageOptionSummary[]>();
  });

  it("rejects ancestor collisions at defineCommand and along a plain route", async () => {
    expect(() =>
      defineCommand({
        name: "tool",
        args: z.object({ repo: z.string().optional() }),
        subCommands: {
          create: defineCommand({ args: z.object({ repo: z.string().optional() }) }),
        },
      }),
    ).toThrow(/Option `--repo` on `create` collides with `--repo` on `tool`/);

    expect(() =>
      defineCommand({
        args: z.object({ dryRun: z.boolean().default(false) }),
        subCommands: {
          create: defineCommand({ args: z.object({ "dry-run": z.boolean().default(false) }) }),
        },
      }),
    ).toThrow(/`--dry-run`/);

    expect(() =>
      defineCommand({
        name: "tool",
        args: z.object({ repo: z.string().optional().meta({ alias: "R" }) }),
        subCommands: {
          create: defineCommand({
            args: z.object({ name: z.string().optional().meta({ alias: "R" }) }),
          }),
        },
      }),
    ).toThrow(/Option `-R` on `create` collides with `-R` on `tool`/);

    const mid = defineCommand({
      subCommands: {
        leaf: defineCommand({ args: z.object({ repo: z.string().optional() }) }),
      },
    });
    expect(() =>
      defineCommand({
        name: "tool",
        args: z.object({ repo: z.string().optional() }),
        subCommands: { mid },
      }),
    ).toThrow(/Option `--repo` on `mid leaf` collides with `--repo` on `tool`/);

    expect(() =>
      defineCommand({
        subCommands: {
          add: defineCommand({ args: z.object({ force: z.boolean().default(false) }) }),
          remove: defineCommand({ args: z.object({ force: z.boolean().default(false) }) }),
        },
      }),
    ).not.toThrow();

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

  it("does not mutate the command definition across calls", async () => {
    const seen: unknown[] = [];
    const child = defineCommand({
      run({ parentArgs }) {
        seen.push(parentArgs);
      },
    });
    const root = defineCommand({
      name: "mycli",
      args: z.object({ repo: z.string() }),
      subCommands: { create: child },
    });
    await expect(runCommand(root, ["create", "--repo", "a"])).resolves.toBe(0);
    await expect(runCommand(root, ["--repo", "b", "create"])).resolves.toBe(0);
    expect(seen).toEqual([{ repo: "a" }, { repo: "b" }]);
    expect(root.subCommands?.create).toBe(child);
    expect(child).not.toHaveProperty("parentArgs");
    expect(child).not.toHaveProperty("name");
  });

  it("keeps an empty option value given as its own argument", async () => {
    const seen: unknown[] = [];
    const root = defineCommand({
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
      run({ args, parentArgs }) {
        seen.push({ args, parentArgs });
      },
    });
    const nested = defineCommand({
      args: z.object({ repo: z.string() }),
      subCommands: { create: child },
    });
    await expect(runCommand(nested, ["create", "--name", "a", "--repo", ""])).resolves.toBe(0);
    expect(seen[3]).toEqual({ args: { name: "a" }, parentArgs: { repo: "" } });
  });

  it("splits a short cluster across the ancestor and the child", async () => {
    const seen = vi.fn();
    const root = defineCommand({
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
          run({ args, parentArgs }) {
            seen(args, parentArgs);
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
      allowUnknownArgs: true,
      args: z.object({ verbose: z.boolean().default(false).meta({ alias: "V" }) }),
      subCommands: {
        create: defineCommand({
          args: z.object({ positionals: z.tuple([z.string()]) }),
          run({ args, parentArgs, input }) {
            unknownSeen(args, parentArgs, input.unknown);
          },
        }),
      },
    });
    await expect(runCommand(unknownRoot, ["create", "a", "-Vx"])).resolves.toBe(0);
    expect(unknownSeen).toHaveBeenCalledExactlyOnceWith({ positionals: ["a"] }, { verbose: true }, [
      "-x",
    ]);

    const rejected = await runCommand(root, ["create", "-Vq"]).then(
      () => undefined,
      (caught: unknown) => caught,
    );
    expect(rejected).toBeInstanceOf(HackshValidationError);
    expect(rejected).toMatchObject({
      usage: { commandPath: ["create"] },
      issues: [{ arg: "-q", reason: "unexpected-argument" }],
    });
  });
});

const plainChild = defineCommand({
  run({ parentArgs }) {
    expectTypeOf(parentArgs).toEqualTypeOf<unknown>();
  },
});
defineCommand({
  args: repoSchema,
  subCommands: { plain: plainChild },
});

const leaf = defineCommandWith<unknown, { repo: string; branch: string }>()({
  run({ parentArgs }) {
    expectTypeOf(parentArgs.repo).toEqualTypeOf<string>();
    expectTypeOf(parentArgs.branch).toEqualTypeOf<string>();
  },
});
const typedMid = defineCommandWith<unknown, { repo: string }>()({
  args: z.object({ branch: z.string() }),
  subCommands: { leaf },
});
defineCommand({
  args: repoSchema,
  subCommands: { mid: typedMid },
});

const defineApp = defineCommandWith<{ tenant: string }, { repo: string }>();
defineApp({
  run({ data, parentArgs }) {
    expectTypeOf(data.tenant).toEqualTypeOf<string>();
    expectTypeOf(parentArgs.repo).toEqualTypeOf<string>();
  },
});

function rejectedParentOptions(): void {
  const needsMissing = defineCommandWith<unknown, { missing: string }>()({
    run({ parentArgs }) {
      expectTypeOf(parentArgs.missing).toEqualTypeOf<string>();
    },
  });
  defineCommand({
    args: repoSchema,
    // @ts-expect-error repo does not provide missing
    subCommands: { needsMissing },
  });
  const needsRepo = defineCommandWith<unknown, { repo: string }>()({ run() {} });
  // @ts-expect-error no ancestor defines repo
  defineCommand({ subCommands: { needsRepo } });
}

void rejectedParentOptions;
