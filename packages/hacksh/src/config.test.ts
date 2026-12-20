import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, expectTypeOf, it, vi } from "vite-plus/test";
import { z } from "zod";
import {
  defineCommand,
  explainCommand,
  loadConfig,
  parseArgs,
  runCommand,
  runMain,
  type LoadedConfig,
} from "./index.ts";
import { summarizeError } from "./errors.ts";
import { runTestCommand } from "./testing.ts";

const SECRET = "super-secret-token";

async function withTemp(run: (dir: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), "hacksh-config-"));
  try {
    await run(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

describe("config precedence", () => {
  const layers = (
    project?: Record<string, unknown>,
    user?: Record<string, unknown>,
  ): LoadedConfig => ({
    layers: [
      ...(project
        ? [{ scope: "project" as const, file: "/proj/hacksh-cfg.config.json", data: project }]
        : []),
      ...(user ? [{ scope: "user" as const, file: "/home/config.json", data: user }] : []),
    ],
  });

  const command = defineCommand({
    name: "hacksh-cfg",
    args: z.object({
      profile: z.string().default("fallback"),
      port: z.number().optional(),
      tag: z.array(z.string()).optional(),
      meta: z.object({ a: z.number() }).optional(),
      token: z.string().optional().meta({ config: "auth.token" }),
      ignored: z.string().default("local").meta({ config: false }),
      positionals: z.array(z.string()).optional(),
    }),
    run: () => 0,
  });

  it("uses CLI, then env, then project, then user, then the schema default", async () => {
    const config = layers({ profile: "project", port: 8080 }, { profile: "user" });
    await expect(parseArgs(command, [], { config })).resolves.toMatchObject({
      args: { profile: "project", port: 8080, ignored: "local" },
    });
    await expect(
      parseArgs(command, [], { config: layers(undefined, { profile: "user" }) }),
    ).resolves.toMatchObject({ args: { profile: "user" } });
    await expect(
      parseArgs(command, [], { env: { HACKSH_CFG_PROFILE: "env" }, config }),
    ).resolves.toMatchObject({ args: { profile: "env" } });
    await expect(
      parseArgs(command, ["--profile", "cli"], { env: { HACKSH_CFG_PROFILE: "env" }, config }),
    ).resolves.toMatchObject({ args: { profile: "cli" } });
    await expect(parseArgs(command, [], { config: layers({}, {}) })).resolves.toMatchObject({
      args: { profile: "fallback" },
    });
  });

  it("passes arrays and objects through and leaves positionals and unknown keys alone", async () => {
    const config = layers({
      tag: ["a", "b"],
      meta: { a: 1 },
      positionals: ["from-config"],
      token: SECRET,
      unused: SECRET,
    });
    await expect(parseArgs(command, ["from-cli"], { config })).resolves.toMatchObject({
      args: { tag: ["a", "b"], meta: { a: 1 }, positionals: ["from-cli"] },
    });
    await expect(parseArgs(command, ["from-cli", "--tag", "c"], { config })).resolves.toMatchObject(
      { args: { tag: ["c"] } },
    );
    await expect(
      parseArgs(command, ["from-cli", "--meta", '{"a":2}'], { config }),
    ).resolves.toMatchObject({ args: { meta: { a: 2 } } });
    expect(JSON.stringify(await parseArgs(command, ["from-cli"], { config }))).not.toContain(
      SECRET,
    );
  });

  it("reads a custom key path and labels a bad config value with its file", async () => {
    await expect(
      parseArgs(command, [], { config: layers({ auth: { token: "t" } }) }),
    ).resolves.toMatchObject({ args: { token: "t" } });
    const invalid = await parseArgs(command, [], {
      config: layers({ profile: 1, unused: SECRET }),
    }).catch((error: unknown) => error);
    expect(invalid).toMatchObject({
      detail: {
        kind: "validation",
        issues: [{ arg: "/proj/hacksh-cfg.config.json:profile", option: "profile" }],
      },
    });
    expect(JSON.stringify(summarizeError(invalid))).not.toContain(SECRET);
  });

  it("rejects duplicate config keys and keys that collide with a subcommand", async () => {
    const duplicate = defineCommand({
      name: "hacksh-cfg",
      args: z.object({
        left: z.string().optional().meta({ config: "profile" }),
        right: z.string().optional().meta({ config: "profile" }),
      }),
    });
    await expect(parseArgs(duplicate, [], { config: layers({}) })).rejects.toThrow(
      /Config key `profile` is used by both `--left` and `--right`/,
    );

    const nested = defineCommand({
      name: "hacksh-cfg",
      args: z.object({ deploy: z.string().optional() }),
      subCommands: { deploy: defineCommand({ run: () => 0 }) },
    });
    await expect(parseArgs(nested, [], { config: layers({}) })).rejects.toThrow(
      /Config key `deploy` for `--deploy` conflicts with subcommand `deploy`/,
    );
    expect(() =>
      defineCommand({
        args: z.object({
          positionals: z.tuple([z.string().meta({ config: "name" })]),
        }),
      }),
    ).toThrow(/cannot have alias, env, config, or valueName metadata/);
    expect(() =>
      defineCommand({
        args: z.object({ profile: z.string().meta({ config: "" }) }),
      }),
    ).toThrow(TypeError);
  });
});

describe("runCommand config", () => {
  it("accepts config search options without a top-level cwd across invocation APIs", () => {
    type ConfigOption = boolean | LoadedConfig | { cwd?: string } | undefined;
    type CommandOptions = NonNullable<Parameters<typeof runCommand>[2]>;
    type MainOptions = NonNullable<Parameters<typeof runMain>[1]>;
    type ExplainOptions = NonNullable<Parameters<typeof explainCommand>[2]>;
    type TestOptions = NonNullable<Parameters<typeof runTestCommand>[2]>;
    expectTypeOf<CommandOptions["config"]>().toEqualTypeOf<ConfigOption>();
    expectTypeOf<MainOptions["config"]>().toEqualTypeOf<ConfigOption>();
    expectTypeOf<ExplainOptions["config"]>().toEqualTypeOf<ConfigOption>();
    expectTypeOf<TestOptions["config"]>().toEqualTypeOf<ConfigOption>();
    expectTypeOf<CommandOptions>().not.toHaveProperty("cwd");
    expectTypeOf<MainOptions>().not.toHaveProperty("cwd");
    expectTypeOf<ExplainOptions>().not.toHaveProperty("cwd");
    expectTypeOf<TestOptions>().not.toHaveProperty("cwd");
  });

  it("keeps root options at the root and nests subcommand options", async () => {
    let captured: unknown;
    const deploy = defineCommand({
      args: z.object({ dryRun: z.boolean().default(false) }),
      run: ({ args, rootArgs }) => {
        captured = { args, rootArgs };
      },
    });
    const root = defineCommand({
      name: "hacksh-cfg",
      args: z.object({
        profile: z.string().default("fallback"),
      }),
      subCommands: { deploy },
    });
    const exitCode = await runCommand(root, ["deploy"], {
      env: {},
      config: {
        layers: [
          {
            scope: "project",
            file: "/proj/hacksh-cfg.config.json",
            data: { profile: "prod", deploy: { dryRun: true } },
          },
        ],
      },
    });
    expect(exitCode).toBe(0);
    expect(captured).toEqual({
      args: { dryRun: true },
      rootArgs: { profile: "prod" },
    });
  });

  it("does not read config files unless config is enabled, including help and version", async () => {
    await withTemp(async (root) => {
      const home = join(root, "home");
      const project = join(home, "app");
      await mkdir(project, { recursive: true });
      await writeFile(join(project, "hacksh-cfg.config.json"), JSON.stringify({ profile: SECRET }));
      let profile = "";
      const command = defineCommand({
        name: "hacksh-cfg",
        version: "1.2.3",
        args: z.object({ profile: z.string().default("fallback") }),
        run: ({ args }) => {
          profile = args.profile;
        },
      });
      await runCommand(command, [], { homeDir: home, env: {} });
      expect(profile).toBe("fallback");

      const options = { homeDir: home, env: {}, config: { cwd: project } };
      await runCommand(command, [], options);
      expect(profile).toBe(SECRET);

      profile = "";
      expect((await runTestCommand(command, [], options)).exitCode).toBe(0);
      expect(profile).toBe(SECRET);

      const previousExitCode = process.exitCode;
      const exit = vi.spyOn(process, "exit").mockImplementation((code) => {
        throw new Error(`Unexpected process exit: ${code}`);
      });
      try {
        profile = "";
        await runMain(command, { ...options, argv: [] });
        expect(profile).toBe(SECRET);
      } finally {
        exit.mockRestore();
        process.exitCode = previousExitCode;
      }

      let ran = false;
      const helped = defineCommand({
        name: "hacksh-cfg",
        version: "1.2.3",
        args: z.object({ profile: z.string().default("fallback") }),
        run: () => {
          ran = true;
        },
      });
      await writeFile(join(project, "hacksh-cfg.config.json"), `{\n  "token": "${SECRET}"\n`);
      const help = await runTestCommand(helped, ["--help"], options);
      const version = await runTestCommand(helped, ["--version"], options);
      expect(ran).toBe(false);
      expect(help.exitCode).toBe(0);
      expect(help.error).toBeUndefined();
      expect(version.exitCode).toBe(0);
      expect(JSON.stringify(help.events)).not.toContain(SECRET);
      expect(JSON.stringify(version.events)).not.toContain(SECRET);
    });
  });

  it("defaults config search to the process cwd and skips file I/O for preloaded or disabled config", async () => {
    await withTemp(async (project) => {
      const file = join(project, "hacksh-cfg.config.json");
      await writeFile(file, JSON.stringify({ profile: "from-disk" }));
      const profiles: string[] = [];
      const command = defineCommand({
        name: "hacksh-cfg",
        args: z.object({ profile: z.string().default("fallback") }),
        run: ({ args }) => {
          profiles.push(args.profile);
        },
      });
      const options = { homeDir: project, env: {} };
      const cwd = vi.spyOn(process, "cwd").mockReturnValue(project);
      try {
        await runCommand(command, [], { ...options, config: true });
        await runCommand(command, [], { ...options, config: {} });
        expect(profiles).toEqual(["from-disk", "from-disk"]);

        const loaded = await loadConfig({ ...options, name: "hacksh-cfg" });
        await writeFile(file, "{");
        await runCommand(command, [], { ...options, config: loaded });
        await runCommand(command, [], { ...options, config: false });
        expect(profiles.slice(2)).toEqual(["from-disk", "fallback"]);
      } finally {
        cwd.mockRestore();
      }
    });
  });

  it("isolates runTestCommand project config search unless cwd is explicit", async () => {
    await withTemp(async (root) => {
      const child = join(root, "child");
      const project = join(root, "project");
      await mkdir(child);
      await mkdir(project);
      await writeFile(join(root, "hacksh-cfg.config.json"), JSON.stringify({ profile: "ambient" }));
      await writeFile(
        join(project, "hacksh-cfg.config.json"),
        JSON.stringify({ profile: "fixture" }),
      );
      const profiles: string[] = [];
      const command = defineCommand({
        name: "hacksh-cfg",
        args: z.object({ profile: z.string().default("fallback") }),
        run: ({ args }) => {
          profiles.push(args.profile);
        },
      });
      const cwd = vi.spyOn(process, "cwd").mockReturnValue(child);
      try {
        await runTestCommand(command, [], { config: true });
        await runTestCommand(command, [], { config: {} });
        await runTestCommand(command, [], { config: { cwd: project } });
        expect(profiles).toEqual(["fallback", "fallback", "fixture"]);
      } finally {
        cwd.mockRestore();
      }
    });
  });

  it.each<[unknown]>([[null], ["true"], [[]], [{ layers: undefined }], [{ cwd: null }]])(
    "rejects invalid config options: %j",
    async (config) => {
      const command = defineCommand({ name: "hacksh-cfg", run() {} });
      await expect(runCommand(command, [], { config: config as LoadedConfig })).rejects.toThrow(
        TypeError,
      );
    },
  );

  it("preserves root app paths when copying a child command's context", async () => {
    let configPath: string | undefined;
    const child = defineCommand({
      run(ctx) {
        const copy = { ...ctx };
        expect(copy.paths).toBe(ctx.paths);
        configPath = copy.paths?.config;
      },
    });
    const named = defineCommand({
      name: "hacksh-cfg",
      subCommands: { child },
    });
    await runCommand(named, ["child"], {
      env: { XDG_CONFIG_HOME: "/xdg" },
      homeDir: "/home/ada",
      platform: "linux",
    });
    expect(configPath).toBe("/xdg/hacksh-cfg");
    configPath = undefined;
    await runTestCommand(named, ["child"]);
    expect(configPath).toBe(
      process.platform === "win32"
        ? "C:\\hacksh-test-unavailable\\AppData\\Roaming\\hacksh-cfg"
        : "/hacksh-test-unavailable/.config/hacksh-cfg",
    );
  });

  it("runs a named command when the home directory cannot resolve app paths", async () => {
    let ran = false;
    const command = defineCommand({
      name: "hacksh-cfg",
      run() {
        ran = true;
        return 0;
      },
    });
    await expect(
      runCommand(command, [], {
        env: {},
        homeDir: "relative/home",
        platform: "linux",
      }),
    ).resolves.toBe(0);
    expect(ran).toBe(true);

    ran = false;
    await expect(
      runCommand(command, [], {
        env: {},
        homeDir: "relative/home",
        platform: "win32",
      }),
    ).resolves.toBe(0);
    expect(ran).toBe(true);
  });

  it("throws when the handler reads app paths and the home directory is not absolute", async () => {
    let started = false;
    const command = defineCommand({
      name: "hacksh-cfg",
      run(ctx) {
        started = true;
        void ctx.paths;
      },
    });
    await expect(
      runCommand(command, [], {
        env: {},
        homeDir: "relative/home",
        platform: "linux",
      }),
    ).rejects.toThrow(TypeError);
    expect(started).toBe(true);
  });

  it("reports a config failure from the test harness without usage or secrets", async () => {
    await withTemp(async (root) => {
      const home = join(root, "home");
      const project = join(home, "app");
      await mkdir(project, { recursive: true });
      await writeFile(join(project, "hacksh-cfg.config.json"), SECRET);
      const command = defineCommand({
        name: "hacksh-cfg",
        args: z.object({ profile: z.string().default("fallback") }),
        run: () => 0,
      });
      const result = await runTestCommand(command, [], {
        config: { cwd: project },
        homeDir: home,
        env: {},
      });
      expect(result.exitCode).toBe(1);
      expect(result.error).toMatchObject({
        detail: { kind: "config", reason: "parse" },
        message: `Invalid config file: ${join(project, "hacksh-cfg.config.json")}`,
      });
      expect(result.events.some((event) => event.type === "usage")).toBe(false);
      expect(JSON.stringify(result.events)).not.toContain(SECRET);
      expect(result.events.find((event) => event.type === "error")).toMatchObject({
        error: { kind: "config", reason: "parse", file: join(project, "hacksh-cfg.config.json") },
      });
    });
  });
});
