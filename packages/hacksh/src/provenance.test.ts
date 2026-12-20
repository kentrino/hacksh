import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, expectTypeOf, it, vi } from "vite-plus/test";
import { z } from "zod";
import {
  defineCommand,
  describeCommandTree,
  explainCommand,
  HackshError,
  parseArgs,
  renderExplanation,
  renderUsage,
  summarizeUsage,
  type CommandExplanation,
  type CommandSegmentExplanation,
  type ValidationIssue,
  type UsageArgumentSummary,
  type UsageOptionSummary,
  type LoadedConfig,
  type ValueExplanation,
  type ValueSource,
} from "./index.ts";

const SECRET = "super-secret-token";
const SECRET_FILE = "secret-from-file";
const SECRET_DEFAULT = "secret-from-default";
const OBJECT_SECRET = "object-secret";

async function withTemp(run: (dir: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), "hacksh-provenance-"));
  try {
    await run(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function layers(project?: Record<string, unknown>, user?: Record<string, unknown>): LoadedConfig {
  return {
    layers: [
      ...(project
        ? [{ scope: "project" as const, file: "/proj/hacksh-cfg.config.json", data: project }]
        : []),
      ...(user ? [{ scope: "user" as const, file: "/home/config.json", data: user }] : []),
    ],
  };
}

function byName(explanation: CommandSegmentExplanation, name: string) {
  const found = explanation.values.find((item) => item.name === name);
  expect(found, name).toBeDefined();
  return found!;
}

describe("explainCommand for a single segment", () => {
  const command = defineCommand({
    name: "hacksh-cfg",
    args: z.object({
      profile: z.string().default("fallback"),
      port: z.number().optional(),
      note: z.string().optional(),
      tag: z.array(z.string()).optional(),
      meta: z.object({ a: z.number() }).optional(),
      verbose: z.boolean().default(true),
      password: z.string().optional(),
      token: z.string().default(SECRET_DEFAULT).meta({ secret: true }),
      tags: z.array(z.string()).optional().meta({ secret: true }),
      bag: z.object({ token: z.string() }).optional().meta({ secret: true }),
      positionals: z.tuple(
        [
          z.string().meta({ title: "DEST" }),
          z.string().meta({ title: "TOKEN", secret: true }),
          z.string().optional().meta({ title: "NOTE" }),
        ],
        z.string().meta({ title: "FILES" }),
      ),
    }),
  });

  const config = layers(
    { profile: "from-project", port: 8080, token: SECRET_FILE, bag: { token: OBJECT_SECRET } },
    { profile: "from-user", port: 7, token: "secret-from-user" },
  );
  const env = { HACKSH_CFG_PROFILE: "from-env", HACKSH_CFG_TOKEN: SECRET };

  it("narrows the public value explanation by status and redaction", async () => {
    const explained = await explainCommand(command, ["out", "hidden"], { env, config });
    for (const field of explained.segments[0]!.values) {
      if (field.status !== "unset") {
        expectTypeOf(field.source.kind).toEqualTypeOf<ValueSource["kind"]>();
      }
      if (field.status !== "unset" && !field.redacted) {
        expectTypeOf(field.value).toEqualTypeOf<unknown>();
        expectTypeOf(field).toMatchTypeOf<{ readonly value: unknown }>();
      }
    }
  });

  it("narrows option and positional sources by kind", async () => {
    const explained = await explainCommand(command, ["--profile", "cli", "out", "hidden"], {
      env: {},
    });
    const cliSources = [];
    for (const value of explained.segments[0]!.values) {
      if (value.status === "unset") continue;
      switch (value.source.kind) {
        case "option":
          expectTypeOf(value.source.flag).toEqualTypeOf<string>();
          expectTypeOf(value.source.count).toEqualTypeOf<number | undefined>();
          cliSources.push(value.source.flag);
          break;
        case "positional":
          expectTypeOf(value.source.position).toEqualTypeOf<number>();
          cliSources.push(value.source.position);
          break;
      }
    }
    expect(cliSources).toEqual(["--profile", 1, 2]);
  });

  it("rejects impossible public value explanations", () => {
    type Base = Pick<ValueExplanation, "name" | "kind" | "shadowed">;
    type Unset = Base & { status: "unset" };
    type Set = Base & { status: "set" };
    type Default = Base & { status: "default" };
    type Sourced = { source: ValueSource };
    type Visible = { value: string };
    type Redacted = { redacted: true };

    expectTypeOf<Unset & Sourced>().not.toMatchTypeOf<ValueExplanation>();
    expectTypeOf<Unset & Visible>().not.toMatchTypeOf<ValueExplanation>();
    expectTypeOf<Unset & Redacted>().not.toMatchTypeOf<ValueExplanation>();
    expectTypeOf<Set & Visible>().not.toMatchTypeOf<ValueExplanation>();
    expectTypeOf<Default & Redacted>().not.toMatchTypeOf<ValueExplanation>();
    expectTypeOf<Set & Sourced>().not.toMatchTypeOf<ValueExplanation>();
    expectTypeOf<Set & Sourced & Visible & Redacted>().not.toMatchTypeOf<ValueExplanation>();
  });

  it("reports the adopted layer and the shadowed candidates in priority order", async () => {
    const explained = await explainCommand(command, ["--profile", "from-cli", "out", "hidden"], {
      env,
      config,
    });
    expect(explained.ok).toBe(true);
    expect(explained.commandPath).toEqual([]);
    expect(explained.segments.map((segment) => segment.commandPath)).toEqual([[]]);
    expect(explained.issues).toEqual([]);
    if (explained.ok) {
      expectTypeOf(explained.issues).toEqualTypeOf<readonly []>();
    }
    expect(byName(explained.segments[0]!, "profile")).toEqual({
      name: "profile",
      kind: "option",
      flag: "--profile",
      status: "set",
      source: { kind: "option", flag: "--profile" },
      value: "from-cli",
      shadowed: [
        { source: { kind: "env", name: "HACKSH_CFG_PROFILE" }, value: "from-env" },
        {
          source: {
            kind: "config",
            scope: "project",
            file: "/proj/hacksh-cfg.config.json",
            keyPath: ["profile"],
          },
          value: "from-project",
        },
        {
          source: {
            kind: "config",
            scope: "user",
            file: "/home/config.json",
            keyPath: ["profile"],
          },
          value: "from-user",
        },
        { source: { kind: "default" }, value: "fallback" },
      ],
    });
    expect(byName(explained.segments[0]!, "port")).toEqual({
      name: "port",
      kind: "option",
      flag: "--port",
      status: "set",
      source: {
        kind: "config",
        scope: "project",
        file: "/proj/hacksh-cfg.config.json",
        keyPath: ["port"],
      },
      value: 8080,
      shadowed: [
        {
          source: { kind: "config", scope: "user", file: "/home/config.json", keyPath: ["port"] },
          value: 7,
        },
      ],
    });
    expect(byName(explained.segments[0]!, "note")).toEqual({
      name: "note",
      kind: "option",
      flag: "--note",
      status: "unset",
      shadowed: [],
    });
    await expect(
      parseArgs(command, ["--profile", "from-cli", "out", "hidden"], { env, config }),
    ).resolves.toMatchObject({ args: { profile: "from-cli", port: 8080 } });

    const fromEnv = await explainCommand(command, ["out", "hidden"], { env, config });
    expect(byName(fromEnv.segments[0]!, "profile").source).toEqual({
      kind: "env",
      name: "HACKSH_CFG_PROFILE",
    });
    expect(byName(fromEnv.segments[0]!, "profile").value).toBe("from-env");
    const fromDefault = await explainCommand(command, ["out", "hidden"], { env: {} });
    expect(byName(fromDefault.segments[0]!, "profile")).toMatchObject({
      status: "default",
      source: { kind: "default" },
      value: "fallback",
      shadowed: [],
    });
  });

  it("explains positionals, repeatable options, JSON objects, and negation", async () => {
    const explained = await explainCommand(
      command,
      [
        "--tag",
        "a",
        "--tag",
        "b",
        "--meta",
        '{"a":1}',
        "--no-verbose",
        "out",
        "hidden-positional",
        "note",
        "file-a",
        "file-b",
      ],
      { env: {} },
    );
    expect(explained.ok).toBe(true);
    expect(byName(explained.segments[0]!, "tag")).toMatchObject({
      status: "set",
      value: ["a", "b"],
      source: { kind: "option", flag: "--tag", count: 2 },
    });
    const once = await explainCommand(command, ["--tag", "a", "out", "hidden"], { env: {} });
    expect(byName(once.segments[0]!, "tag").source).toEqual({ kind: "option", flag: "--tag" });
    expect(byName(explained.segments[0]!, "meta")).toMatchObject({
      value: { a: 1 },
      source: { kind: "option", flag: "--meta" },
    });
    expect(byName(explained.segments[0]!, "verbose")).toEqual({
      name: "verbose",
      kind: "option",
      flag: "--no-verbose",
      status: "set",
      source: { kind: "option", flag: "--no-verbose" },
      value: false,
      shadowed: [{ source: { kind: "default" }, value: true }],
    });
    expect(byName(explained.segments[0]!, "DEST")).toMatchObject({
      kind: "argument",
      status: "set",
      value: "out",
      source: { kind: "positional", position: 1 },
    });
    expect(byName(explained.segments[0]!, "NOTE")).toMatchObject({
      value: "note",
      source: { kind: "positional", position: 3 },
    });
    expect(byName(explained.segments[0]!, "FILES")).toMatchObject({
      value: ["file-a", "file-b"],
      source: { kind: "positional", position: 4 },
    });

    const optional = await explainCommand(command, ["out", "hidden"], { env: {} });
    expect(byName(optional.segments[0]!, "FILES")).toEqual({
      name: "FILES",
      kind: "argument",
      status: "unset",
      shadowed: [],
    });
  });

  it("redacts secret options and positionals without inferring secrecy from the name", async () => {
    const explained = await explainCommand(
      command,
      [
        "--password",
        "visible-password",
        "--token",
        SECRET,
        "--tags",
        "secret-a",
        "--tags",
        "secret-b",
        "--bag",
        JSON.stringify({ token: OBJECT_SECRET }),
        "out",
        "positional-secret",
        "note",
      ],
      { env, config },
    );
    expect(explained.ok).toBe(true);
    expect(byName(explained.segments[0]!, "password")).toMatchObject({
      value: "visible-password",
      status: "set",
    });
    expect(byName(explained.segments[0]!, "password")).not.toHaveProperty("redacted");

    const token = byName(explained.segments[0]!, "token");
    expect(token).toEqual({
      name: "token",
      kind: "option",
      flag: "--token",
      status: "set",
      source: { kind: "option", flag: "--token" },
      redacted: true,
      shadowed: [
        { source: { kind: "env", name: "HACKSH_CFG_TOKEN" }, redacted: true },
        {
          source: {
            kind: "config",
            scope: "project",
            file: "/proj/hacksh-cfg.config.json",
            keyPath: ["token"],
          },
          redacted: true,
        },
        {
          source: { kind: "config", scope: "user", file: "/home/config.json", keyPath: ["token"] },
          redacted: true,
        },
        { source: { kind: "default" }, redacted: true },
      ],
    });
    expect(token).not.toHaveProperty("value");
    expect(byName(explained.segments[0]!, "tags")).toMatchObject({
      redacted: true,
      source: { kind: "option", flag: "--tags", count: 2 },
    });
    expect(byName(explained.segments[0]!, "tags")).not.toHaveProperty("value");
    expect(byName(explained.segments[0]!, "bag")).toMatchObject({ redacted: true });
    expect(byName(explained.segments[0]!, "bag")).not.toHaveProperty("value");
    expect(byName(explained.segments[0]!, "bag").shadowed[0]).toEqual({
      source: {
        kind: "config",
        scope: "project",
        file: "/proj/hacksh-cfg.config.json",
        keyPath: ["bag"],
      },
      redacted: true,
    });
    expect(byName(explained.segments[0]!, "TOKEN")).toEqual({
      name: "TOKEN",
      kind: "argument",
      status: "set",
      source: { kind: "positional", position: 2 },
      redacted: true,
      shadowed: [],
    });

    const rendered = renderExplanation(explained);
    const serialized = JSON.stringify(explained);
    for (const secret of [
      SECRET,
      SECRET_FILE,
      SECRET_DEFAULT,
      OBJECT_SECRET,
      "secret-a",
      "secret-b",
      "positional-secret",
      "secret-from-user",
    ]) {
      expect(rendered).not.toContain(secret);
      expect(serialized).not.toContain(secret);
    }
    expect(rendered).toContain("[REDACTED]");
    expect(rendered).toContain("visible-password");
    expect(rendered).toContain("HACKSH_CFG_TOKEN");
    expect(summarizeUsage(command).options.find((option) => option.name === "token")).toMatchObject(
      {
        secret: true,
        env: "HACKSH_CFG_TOKEN",
      },
    );
    expect(
      summarizeUsage(command).options.find((option) => option.name === "token"),
    ).not.toHaveProperty("defaultValue");
    expect(renderUsage(command)).not.toContain(SECRET_DEFAULT);
    expect(renderUsage(command)).toContain("HACKSH_CFG_TOKEN");
    expect(
      describeCommandTree(command).options.find((option) => option.name === "token"),
    ).not.toHaveProperty("defaultValue");
    expect(
      describeCommandTree(command).arguments.find((argument) => argument.name === "TOKEN"),
    ).toMatchObject({
      secret: true,
    });
    expectTypeOf<UsageOptionSummary["secret"]>().toEqualTypeOf<boolean>();
    expectTypeOf<UsageArgumentSummary["secret"]>().toEqualTypeOf<boolean>();
  });

  it("keeps provenance when validation fails and throws for invalid definitions", async () => {
    const invalid = await explainCommand(command, ["--port", "nope", "out", "note", "hidden"], {
      env: {},
    });
    expect(invalid.ok).toBe(false);
    if (!invalid.ok) {
      expectTypeOf(invalid.issues[0]).toEqualTypeOf<ValidationIssue>();
    }
    expect(invalid.issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ option: "port", reason: "invalid-value" }),
      ]),
    );
    expect(byName(invalid.segments[0]!, "port")).toMatchObject({
      status: "set",
      value: "nope",
      source: { kind: "option", flag: "--port" },
    });

    const missing = await explainCommand(command, ["--profile"], { env: {} });
    expect(missing.ok).toBe(false);
    expect(missing.issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ option: "profile", reason: "missing-value" }),
      ]),
    );
    expect(byName(missing.segments[0]!, "profile")).toMatchObject({
      status: "set",
      source: { kind: "option", flag: "--profile" },
    });
    expect(byName(missing.segments[0]!, "profile")).toHaveProperty("value", undefined);
    expect(renderExplanation(missing)).toContain("--profile  (missing)  cli --profile");

    const brokenJson = await explainCommand(command, ["--meta", "nope", "out", "note", "hidden"], {
      env: {},
    });
    expect(brokenJson.ok).toBe(false);
    expect(brokenJson.issues).toEqual(
      expect.arrayContaining([expect.objectContaining({ option: "meta", reason: "invalid-json" })]),
    );

    const collided = defineCommand({
      name: "app",
      args: z.object({
        one: z.string().meta({ env: "SHARED" }),
        two: z.string().meta({ env: "SHARED" }),
      }),
    });
    await expect(explainCommand(collided, [], { env: {} })).rejects.toThrow(TypeError);
    expect(() =>
      defineCommand({
        args: z.object({ token: z.string().meta({ secret: "yes" } as never) }),
      }),
    ).toThrow(TypeError);
  });

  it("does not redact a missing CLI value for a secret option", async () => {
    const explained = await explainCommand(command, ["--token"], { env: {} });
    const token = byName(explained.segments[0]!, "token");
    expect(token).toMatchObject({
      status: "set",
      source: { kind: "option", flag: "--token" },
      shadowed: [{ source: { kind: "default" }, redacted: true }],
    });
    expect(token).toHaveProperty("value", undefined);
    expect(token).not.toHaveProperty("redacted");
    expect(renderExplanation(explained)).toContain("--token  (missing)  cli --token");
  });

  it("renders adopted values, sources, and shadowed candidates", async () => {
    const explained = await explainCommand(
      command,
      ["--profile", "from-cli", "out", "hidden", "note"],
      { env, config },
    );
    expect(renderExplanation(explained)).toBe(`(root)
  --profile  from-cli  cli --profile
    shadowed:
      env HACKSH_CFG_PROFILE  from-env
      project /proj/hacksh-cfg.config.json profile  from-project
      user /home/config.json profile  from-user
      default  fallback
  --port  8080  project /proj/hacksh-cfg.config.json port
    shadowed:
      user /home/config.json port  7
  --note  (unset)
  --tag  (unset)
  --meta  (unset)
  --verbose  true  default
  --password  (unset)
  --token  [REDACTED]  env HACKSH_CFG_TOKEN
    shadowed:
      project /proj/hacksh-cfg.config.json token  [REDACTED]
      user /home/config.json token  [REDACTED]
      default  [REDACTED]
  --tags  (unset)
  --bag  [REDACTED]  project /proj/hacksh-cfg.config.json bag
  DEST  out  cli position 1
  TOKEN  [REDACTED]  cli position 2
  NOTE  note  cli position 3
  FILES  (unset)`);
  });
});

describe("explainCommand", () => {
  it("rejects issue lists inconsistent with ok", () => {
    type Base = Pick<CommandExplanation, "commandPath" | "segments">;
    expectTypeOf<
      Base & { ok: true; issues: [ValidationIssue] }
    >().not.toMatchTypeOf<CommandExplanation>();
    expectTypeOf<Base & { ok: false; issues: [] }>().not.toMatchTypeOf<CommandExplanation>();
  });

  it("explains nested segments, preserves lifted flags, and does not run", async () => {
    const ran = vi.fn();
    const serve = defineCommand({
      args: z.object({ name: z.string() }),
      run: ran,
    });
    const root = defineCommand({
      name: "app",
      args: z.object({
        repo: z.string().optional().meta({ alias: "r" }),
        verbose: z.boolean().default(false).meta({ alias: "v" }),
      }),
      subCommands: { serve },
      run: ran,
    });

    const explained = await explainCommand(root, ["--verbose", "serve", "--name", "demo"], {
      env: {},
    });
    expect(ran).not.toHaveBeenCalled();
    expect(explained.ok).toBe(true);
    expect(explained.commandPath).toEqual(["serve"]);
    expect(explained.segments.map((segment) => segment.commandPath)).toEqual([[], ["serve"]]);
    expect(byName(explained.segments[0]!, "verbose")).toMatchObject({
      flag: "--verbose",
      value: true,
      source: { kind: "option", flag: "--verbose" },
    });
    expect(explained.segments[0]!.values.map((item) => item.name)).not.toContain("name");
    expect(byName(explained.segments[1]!, "name")).toMatchObject({ value: "demo" });
    expect(explained.segments[1]!.values.map((item) => item.name)).not.toContain("verbose");
    expect(renderExplanation(explained)).toBe(`(root)
  --repo  (unset)
  --verbose  true  cli --verbose
    shadowed:
      default  false

serve
  --name  demo  cli --name`);

    const after = await explainCommand(root, ["serve", "-v", "--name", "demo"], { env: {} });
    expect(byName(after.segments[0]!, "verbose").flag).toBe("-v");
    expect(byName(after.segments[0]!, "verbose").source).toEqual({ kind: "option", flag: "-v" });
    expect(byName(after.segments[1]!, "name").value).toBe("demo");

    const both = await explainCommand(
      root,
      ["--repo", "earlier", "serve", "-r", "later", "--name", "demo"],
      { env: {} },
    );
    expect(both.ok).toBe(false);
    expect(both.issues).toEqual([
      {
        arg: "--repo",
        message: "cannot be specified more than once",
        reason: "duplicate-option",
        option: "repo",
      },
    ]);
    expect(byName(both.segments[0]!, "repo")).toMatchObject({
      flag: "--repo",
      value: "earlier",
      source: { kind: "option", flag: "--repo" },
      shadowed: [{ source: { kind: "option", flag: "-r" }, value: "later" }],
    });
    expect(ran).not.toHaveBeenCalled();
    expectTypeOf(explained).toEqualTypeOf<CommandExplanation>();
  });

  it("redacts every occurrence of a duplicated secret option", async () => {
    const command = defineCommand({
      name: "app",
      args: z.object({ token: z.string().optional().meta({ secret: true, alias: "t" }) }),
    });
    const explained = await explainCommand(command, ["--token", "secret-a", "-t", "secret-b"], {
      env: {},
    });
    expect(explained.ok).toBe(false);
    expect(explained.issues).toEqual([
      {
        arg: "--token",
        message: "cannot be specified more than once",
        reason: "duplicate-option",
        option: "token",
      },
    ]);
    expect(byName(explained.segments[0]!, "token")).toEqual({
      name: "token",
      kind: "option",
      flag: "--token",
      status: "set",
      source: { kind: "option", flag: "--token" },
      redacted: true,
      shadowed: [{ source: { kind: "option", flag: "-t" }, redacted: true }],
    });
    const rendered = renderExplanation(explained);
    const serialized = JSON.stringify(explained);
    for (const secret of ["secret-a", "secret-b"]) {
      expect(rendered).not.toContain(secret);
      expect(serialized).not.toContain(secret);
    }
  });

  it("renders validation issues after the segments when ok is false", async () => {
    const cmd = defineCommand({
      name: "app",
      args: z.object({
        limit: z.coerce.number().int().default(10),
        token: z.string().optional().meta({ secret: true }),
      }),
    });
    const explained = await explainCommand(cmd, ["--limit", "abc", "--token", "tok-secret-value"], {
      env: {},
    });
    expect(explained.ok).toBe(false);
    const rendered = renderExplanation(explained);
    const issueBlock = rendered.slice(rendered.indexOf("Invalid arguments:"));
    expect(rendered).toContain("--limit  abc  cli --limit");
    expect(rendered).toContain(`\n\nInvalid arguments:\n  ${explained.issues[0]?.arg}: `);
    expect(issueBlock.split("\n")).toHaveLength(1 + explained.issues.length);
    expect(rendered).not.toContain("tok-secret-value");

    const valid = await explainCommand(cmd, ["--limit", "5"], { env: {} });
    expect(renderExplanation(valid)).not.toContain("Invalid arguments:");
  });

  it("names the leaf flag when a parent option follows the subcommand", async () => {
    const sub = defineCommand({
      args: z.object({ color: z.boolean().default(false) }),
    });
    const root = defineCommand({
      name: "app",
      args: z.object({ verbose: z.boolean().default(false) }),
      subCommands: { sub },
    });

    const negatedParent = await explainCommand(root, ["sub", "--no-verbose", "--color"], {
      env: {},
    });
    expect(byName(negatedParent.segments[1]!, "color")).toMatchObject({
      flag: "--color",
      value: true,
      source: { kind: "option", flag: "--color" },
    });

    const negatedLeaf = await explainCommand(root, ["sub", "--verbose", "--no-color"], {
      env: {},
    });
    expect(byName(negatedLeaf.segments[1]!, "color")).toMatchObject({
      flag: "--no-color",
      value: false,
      source: { kind: "option", flag: "--no-color" },
    });
  });

  it("records an invalid boolean environment value that the command line overrides", async () => {
    const command = defineCommand({
      name: "app",
      args: z.object({ verbose: z.boolean().default(false) }),
    });
    const explained = await explainCommand(command, ["--verbose"], {
      env: { APP_VERBOSE: "maybe" },
    });
    expect(explained.ok).toBe(true);
    expect(byName(explained.segments[0]!, "verbose")).toMatchObject({
      value: true,
      source: { kind: "option", flag: "--verbose" },
      shadowed: [
        { source: { kind: "env", name: "APP_VERBOSE" }, value: "maybe" },
        { source: { kind: "default" }, value: false },
      ],
    });
  });

  it("explains a command that has no run and loads config without executing", async () => {
    const ran = vi.fn();
    const child = defineCommand({
      args: z.object({ name: z.string().optional() }),
    });
    const root = defineCommand({
      name: "app",
      args: z.object({ profile: z.string().default("fallback") }),
      subCommands: { child },
      run: ran,
    });
    const bare = await explainCommand(root, ["child"], { env: {} });
    expect(bare.ok).toBe(true);
    expect(byName(bare.segments[1]!, "name").status).toBe("unset");
    expect(ran).not.toHaveBeenCalled();

    await withTemp(async (dir) => {
      const home = join(dir, "home");
      const work = join(home, "work");
      const xdg = join(dir, "xdg");
      const userConfig = join(xdg, "app", "config.json");
      const env = { XDG_CONFIG_HOME: xdg };
      await mkdir(join(xdg, "app"), { recursive: true });
      await mkdir(work, { recursive: true });
      await writeFile(join(work, "app.config.json"), JSON.stringify({ profile: "from-project" }));
      await writeFile(userConfig, JSON.stringify({ profile: "from-user" }));
      const loaded = await explainCommand(root, ["child"], {
        env,
        config: { cwd: work },
        homeDir: home,
        platform: "linux",
      });
      expect(byName(loaded.segments[0]!, "profile")).toMatchObject({
        value: "from-project",
        source: {
          kind: "config",
          scope: "project",
          file: join(work, "app.config.json"),
          keyPath: ["profile"],
        },
      });
      expect(byName(loaded.segments[0]!, "profile").shadowed).toEqual([
        {
          source: {
            kind: "config",
            scope: "user",
            file: userConfig,
            keyPath: ["profile"],
          },
          value: "from-user",
        },
        { source: { kind: "default" }, value: "fallback" },
      ]);
      const skipped = await explainCommand(root, ["child"], {
        env,
        homeDir: home,
        platform: "linux",
      });
      expect(byName(skipped.segments[0]!, "profile").value).toBe("fallback");

      await writeFile(join(work, "app.config.json"), "{");
      await expect(
        explainCommand(root, ["child"], {
          env,
          config: { cwd: work },
          homeDir: home,
          platform: "linux",
        }),
      ).rejects.toSatisfy(
        (err: unknown) => err instanceof HackshError && err.detail.kind === "config",
      );
    });
    expect(ran).not.toHaveBeenCalled();
  });

  it("explains config and repeated option validation failures with structured targets", async () => {
    const root = defineCommand({
      name: "app",
      subCommands: {
        child: defineCommand({
          args: z.object({
            tag: z.array(z.string().min(2)).meta({ config: "filters.tags" }),
            mode: z.enum(["dev", "prod"]).meta({ config: "filters.mode" }),
          }),
        }),
      },
    });
    const config = layers(undefined, { filters: { tags: ["ok", "x"], mode: "test" } });
    const fromConfig = await explainCommand(root, ["child"], { env: {}, config });
    expect(fromConfig.ok).toBe(false);
    expect(fromConfig.issues).toEqual([
      {
        arg: "/home/config.json:filters.tags",
        message: expect.any(String),
        reason: "invalid-value",
        option: "tag",
        config: { scope: "user", file: "/home/config.json", keyPath: ["filters", "tags"] },
        index: 2,
        zod: expect.objectContaining({ path: ["tag", 1] }),
      },
      {
        arg: "/home/config.json:filters.mode",
        message: expect.any(String),
        reason: "invalid-value",
        option: "mode",
        config: { scope: "user", file: "/home/config.json", keyPath: ["filters", "mode"] },
        zod: expect.objectContaining({ path: ["mode"] }),
      },
    ]);

    const fromCli = await explainCommand(root, ["child", "--tag", "x", "--mode", "dev"], {
      env: {},
      config,
    });
    expect(fromCli.issues).toEqual([
      {
        arg: "--tag (1st value)",
        message: expect.any(String),
        reason: "invalid-value",
        option: "tag",
        index: 1,
        zod: expect.objectContaining({ path: ["tag", 0] }),
      },
    ]);
  });

  it("throws HackshError with usage detail for an unknown command", async () => {
    const root = defineCommand({
      name: "app",
      subCommands: { serve: defineCommand({ run() {} }) },
    });
    await expect(explainCommand(root, ["missing"], { env: {} })).rejects.toSatisfy(
      (err: unknown) => err instanceof HackshError && err.detail.kind === "usage",
    );
  });
});
