import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterEach, describe, expect, expectTypeOf, it, vi } from "vite-plus/test";
import { z } from "zod";
import {
  defineCommand,
  HackshConfigError,
  loadConfig,
  parseArgs,
  resolveAppPaths,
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

describe("resolveAppPaths", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("uses the process XDG config directory by default, just like loadConfig", async () => {
    await withTemp(async (root) => {
      const name = basename(root);
      const xdg = join(root, "xdg");
      const config = join(xdg, name);
      const file = join(config, "config.json");
      const data = { profile: "user" };
      await mkdir(config, { recursive: true });
      await writeFile(file, JSON.stringify(data));
      vi.stubEnv("XDG_CONFIG_HOME", xdg);

      expect(resolveAppPaths({ name }).config).toBe(config);
      const loaded = await loadConfig({ name });
      expect(loaded.layers).toContainEqual({ scope: "user", file, data });
    });
  });

  it("uses the system home directory when the environment has no app directory overrides", () => {
    for (const key of [
      "XDG_CONFIG_HOME",
      "XDG_CACHE_HOME",
      "XDG_DATA_HOME",
      "XDG_STATE_HOME",
      "APPDATA",
      "LOCALAPPDATA",
    ]) {
      vi.stubEnv(key, undefined);
    }

    const config =
      process.platform === "win32"
        ? join(homedir(), "AppData", "Roaming")
        : join(homedir(), ".config");
    expect(resolveAppPaths({ name: "my-cli" }).config).toBe(join(config, "my-cli"));
  });

  it("uses XDG absolute paths and ignores relative ones on macOS and Linux", () => {
    vi.stubEnv("XDG_CONFIG_HOME", "/process/xdg/config");
    expect(
      resolveAppPaths({
        name: "my-cli",
        platform: "linux",
        homeDir: "/home/ada",
        env: {},
      }),
    ).toEqual({
      config: "/home/ada/.config/my-cli",
      cache: "/home/ada/.cache/my-cli",
      data: "/home/ada/.local/share/my-cli",
      state: "/home/ada/.local/state/my-cli",
    });
    expect(
      resolveAppPaths({
        name: "my-cli",
        platform: "darwin",
        homeDir: "/Users/ada",
        env: {
          XDG_CONFIG_HOME: "relative/config",
          XDG_CACHE_HOME: "/xdg/cache",
          XDG_DATA_HOME: "/xdg/data",
          XDG_STATE_HOME: "/xdg/state",
        },
      }),
    ).toEqual({
      config: "/Users/ada/.config/my-cli",
      cache: "/xdg/cache/my-cli",
      data: "/xdg/data/my-cli",
      state: "/xdg/state/my-cli",
    });
  });

  it("uses Windows app-data fallbacks and prefers absolute XDG and APPDATA values", () => {
    expect(
      resolveAppPaths({
        name: "my-cli",
        platform: "win32",
        homeDir: "C:\\Users\\ada",
        env: { APPDATA: "relative", LOCALAPPDATA: "also-relative" },
      }),
    ).toEqual({
      config: "C:\\Users\\ada\\AppData\\Roaming\\my-cli",
      cache: "C:\\Users\\ada\\AppData\\Local\\my-cli\\cache",
      data: "C:\\Users\\ada\\AppData\\Local\\my-cli\\data",
      state: "C:\\Users\\ada\\AppData\\Local\\my-cli\\state",
    });
    expect(
      resolveAppPaths({
        name: "my-cli",
        platform: "win32",
        env: {
          APPDATA: "D:\\Roaming",
          LOCALAPPDATA: "D:\\Local",
          XDG_CACHE_HOME: "C:\\xdg\\cache",
        },
      }),
    ).toMatchObject({
      config: "D:\\Roaming\\my-cli",
      cache: "C:\\xdg\\cache\\my-cli",
      data: "D:\\Local\\my-cli\\data",
    });
  });

  it("rejects an empty, whitespace, or path-like app name", () => {
    expect(() => resolveAppPaths({ name: "  ", platform: "linux", homeDir: "/home/ada" })).toThrow(
      TypeError,
    );
    expect(() => resolveAppPaths({ name: "a/b", platform: "linux", homeDir: "/home/ada" })).toThrow(
      /path separator/,
    );
    expect(() =>
      resolveAppPaths({ name: "a\\b", platform: "win32", homeDir: "C:\\Users\\ada" }),
    ).toThrow(/path separator/);
  });
});

describe("loadConfig", () => {
  it("stops at the first project file and at the home directory", async () => {
    await withTemp(async (root) => {
      const home = join(root, "home");
      const parent = join(home, "parent");
      const child = join(parent, "child");
      const outside = join(root, "outside");
      const work = join(root, "work");
      await mkdir(child, { recursive: true });
      await mkdir(outside, { recursive: true });
      await mkdir(work, { recursive: true });
      await writeFile(
        join(parent, "hacksh-cfg.config.json"),
        JSON.stringify({ profile: "parent", region: "us" }),
      );
      await writeFile(join(child, "hacksh-cfg.config.json"), JSON.stringify({ profile: "child" }));
      await writeFile(
        join(outside, "hacksh-cfg.config.json"),
        JSON.stringify({ profile: "outside" }),
      );
      await writeFile(join(root, "hacksh-cfg.config.json"), JSON.stringify({ profile: "high" }));

      const nearest = await loadConfig({
        name: "hacksh-cfg",
        cwd: child,
        homeDir: home,
        env: {},
      });
      expect(nearest.layers).toEqual([
        {
          scope: "project",
          file: join(child, "hacksh-cfg.config.json"),
          data: { profile: "child" },
        },
      ]);

      const bounded = await loadConfig({
        name: "hacksh-cfg",
        cwd: join(home, "parent"),
        homeDir: home,
        env: {},
      });
      expect(bounded.layers.map((layer) => layer.data)).toEqual([
        { profile: "parent", region: "us" },
      ]);

      const inside = await loadConfig({
        name: "hacksh-cfg",
        cwd: join(home, "empty"),
        homeDir: home,
        env: {},
      });
      await mkdir(join(home, "empty"), { recursive: true });
      const stopped = await loadConfig({
        name: "hacksh-cfg",
        cwd: join(home, "empty"),
        homeDir: home,
        env: {},
      });
      expect(inside.layers).toEqual([]);
      expect(stopped.layers).toEqual([]);

      const aboveHome = await loadConfig({
        name: "hacksh-cfg",
        cwd: work,
        homeDir: home,
        env: {},
      });
      expect(aboveHome.layers[0]).toMatchObject({
        scope: "project",
        file: join(root, "hacksh-cfg.config.json"),
        data: { profile: "high" },
      });
    });
  });

  it("reads only the canonical project and user JSON files, in that order", async () => {
    await withTemp(async (root) => {
      const home = join(root, "home");
      const project = join(home, "app");
      const child = join(project, "child");
      const xdg = join(root, "xdg");
      await mkdir(join(xdg, "hacksh-cfg"), { recursive: true });
      await mkdir(child, { recursive: true });
      await writeFile(join(child, ".hacksh-cfgrc.json"), JSON.stringify({ profile: "rc" }));
      await writeFile(join(child, "hacksh-cfg.config.toml"), "profile=from-toml");
      await writeFile(
        join(project, "hacksh-cfg.config.json"),
        JSON.stringify({ profile: "project" }),
      );
      await writeFile(join(xdg, "hacksh-cfg", "config.toml"), "profile=from-toml");
      await writeFile(join(xdg, "hacksh-cfg", "config.json"), JSON.stringify({ profile: "user" }));
      const options = {
        name: "hacksh-cfg",
        cwd: child,
        homeDir: home,
        env: { XDG_CONFIG_HOME: xdg },
      };

      const loaded = await loadConfig(options);
      expect(loaded.layers).toEqual([
        {
          scope: "project",
          file: join(project, "hacksh-cfg.config.json"),
          data: { profile: "project" },
        },
        {
          scope: "user",
          file: join(xdg, "hacksh-cfg", "config.json"),
          data: { profile: "user" },
        },
      ]);

      await rm(join(project, "hacksh-cfg.config.json"));
      await rm(join(xdg, "hacksh-cfg", "config.json"));
      await expect(loadConfig(options)).resolves.toEqual({ layers: [] });
    });
  });

  it("reports invalid JSON, invalid shapes, and unreadable files without their contents", async () => {
    await withTemp(async (root) => {
      const home = join(root, "home");
      const project = join(home, "app");
      await mkdir(project, { recursive: true });
      const broken = join(project, "hacksh-cfg.config.json");
      await writeFile(broken, `{\n  "token": "${SECRET}"\n`);
      const parsed = await loadConfig({
        name: "hacksh-cfg",
        cwd: project,
        homeDir: home,
        env: {},
      }).catch((error: unknown) => error);
      expect(parsed).toBeInstanceOf(HackshConfigError);
      const parseError = parsed as HackshConfigError;
      expect(parseError.reason).toBe("parse");
      expect(parseError.file).toBe(broken);
      expect(parseError.line).toBe(3);
      expect(parseError.column).toBe(1);
      expect(parseError.message).toBe(`Invalid config file: ${broken}`);
      expect(parseError.cause).toBeUndefined();
      expect(JSON.stringify(summarizeError(parseError))).not.toContain(SECRET);

      await writeFile(broken, SECRET);
      const leaked = await loadConfig({
        name: "hacksh-cfg",
        cwd: project,
        homeDir: home,
        env: {},
      }).catch((error: unknown) => error);
      expect(leaked).toMatchObject({
        reason: "parse",
        message: `Invalid config file: ${broken}`,
      });
      expect(JSON.stringify(summarizeError(leaked))).not.toContain(SECRET);
      expect((leaked as HackshConfigError).cause).toBeUndefined();

      await writeFile(broken, JSON.stringify(SECRET));
      const shape = await loadConfig({
        name: "hacksh-cfg",
        cwd: project,
        homeDir: home,
        env: {},
      }).catch((error: unknown) => error);
      expect(shape).toMatchObject({
        reason: "invalid-shape",
        message: `Config file must contain an object: ${broken}`,
      });
      expect(JSON.stringify(summarizeError(shape))).not.toContain(SECRET);

      await rm(broken);
      await mkdir(broken);
      const unreadable = await loadConfig({
        name: "hacksh-cfg",
        cwd: project,
        homeDir: home,
        env: {},
      }).catch((error: unknown) => error);
      expect(unreadable).toMatchObject({
        reason: "read",
        message: `Cannot read config file: ${broken}`,
      });
      expect((unreadable as Error).cause).toBeUndefined();

      await rm(broken, { recursive: true });
      await writeFile(broken, "{}");
      await chmod(broken, 0o000);
      const denied = await loadConfig({
        name: "hacksh-cfg",
        cwd: project,
        homeDir: home,
        env: {},
      }).catch((error: unknown) => error);
      await chmod(broken, 0o644);
      expect(denied).toMatchObject({ reason: "read", file: broken });
    });
  });
});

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
      profile: "project",
      port: 8080,
      ignored: "local",
    });
    await expect(
      parseArgs(command, [], { config: layers(undefined, { profile: "user" }) }),
    ).resolves.toMatchObject({
      profile: "user",
    });
    await expect(
      parseArgs(command, [], { env: { HACKSH_CFG_PROFILE: "env" }, config }),
    ).resolves.toMatchObject({ profile: "env" });
    await expect(
      parseArgs(command, ["--profile", "cli"], { env: { HACKSH_CFG_PROFILE: "env" }, config }),
    ).resolves.toMatchObject({
      profile: "cli",
    });
    await expect(parseArgs(command, [], { config: layers({}, {}) })).resolves.toMatchObject({
      profile: "fallback",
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
      tag: ["a", "b"],
      meta: { a: 1 },
      positionals: ["from-cli"],
    });
    await expect(parseArgs(command, ["from-cli", "--tag", "c"], { config })).resolves.toMatchObject(
      {
        tag: ["c"],
      },
    );
    await expect(
      parseArgs(command, ["from-cli", "--meta", '{"a":2}'], { config }),
    ).resolves.toMatchObject({ meta: { a: 2 } });
    expect(JSON.stringify(await parseArgs(command, ["from-cli"], { config }))).not.toContain(
      SECRET,
    );
  });

  it("reads a custom key path and labels a bad config value with its file", async () => {
    await expect(
      parseArgs(command, [], { config: layers({ auth: { token: "t" } }) }),
    ).resolves.toMatchObject({ token: "t" });
    const invalid = await parseArgs(command, [], {
      config: layers({ profile: 1, unused: SECRET }),
    }).catch((error: unknown) => error);
    expect(invalid).toMatchObject({
      issues: [{ arg: "/proj/hacksh-cfg.config.json:profile", option: "profile" }],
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
    type TestOptions = NonNullable<Parameters<typeof runTestCommand>[2]>;
    expectTypeOf<CommandOptions["config"]>().toEqualTypeOf<ConfigOption>();
    expectTypeOf<MainOptions["config"]>().toEqualTypeOf<ConfigOption>();
    expectTypeOf<TestOptions["config"]>().toEqualTypeOf<ConfigOption>();
    expectTypeOf<CommandOptions>().not.toHaveProperty("cwd");
    expectTypeOf<MainOptions>().not.toHaveProperty("cwd");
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

  it("exposes undefined app paths when the root is unnamed", async () => {
    const unnamed = defineCommand({
      run(ctx) {
        const copy = { ...ctx };
        expect(Object.hasOwn(copy, "paths")).toBe(true);
        expect(copy.paths).toBeUndefined();
        expect(ctx.paths).toBeUndefined();
        return 17;
      },
    });
    await expect(runTestCommand(unnamed, [])).resolves.toMatchObject({ exitCode: 17 });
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

  it("fails config loading without a root name", async () => {
    await withTemp(async (root) => {
      const project = join(root, "app");
      await mkdir(project, { recursive: true });
      await writeFile(join(project, "hacksh-cfg.config.json"), SECRET);
      const nameless = defineCommand({
        args: z.object({ profile: z.string().default("fallback") }),
        run: () => 0,
      });
      await expect(
        runCommand(nameless, [], {
          config: { cwd: project },
          homeDir: root,
          env: {},
        }),
      ).rejects.toThrow(/Cannot load config without a root command name/);
    });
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
        reason: "parse",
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
