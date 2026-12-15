import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { HackshError, summarizeError } from "@hacksh/errors";
import { loadConfig, resolveAppPaths } from "./index.ts";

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
      expect(parsed).toBeInstanceOf(HackshError);
      const parseError = parsed as HackshError;
      expect(parseError.detail).toMatchObject({
        kind: "config",
        reason: "parse",
        file: broken,
        line: 3,
        column: 1,
      });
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
      expect(leaked).toBeInstanceOf(HackshError);
      expect(leaked).toMatchObject({
        detail: { kind: "config", reason: "parse" },
        message: `Invalid config file: ${broken}`,
      });
      expect(JSON.stringify(summarizeError(leaked))).not.toContain(SECRET);
      expect((leaked as HackshError).cause).toBeUndefined();

      await writeFile(broken, JSON.stringify(SECRET));
      const shape = await loadConfig({
        name: "hacksh-cfg",
        cwd: project,
        homeDir: home,
        env: {},
      }).catch((error: unknown) => error);
      expect(shape).toBeInstanceOf(HackshError);
      expect(shape).toMatchObject({
        detail: { kind: "config", reason: "invalid-shape" },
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
      expect(unreadable).toBeInstanceOf(HackshError);
      expect(unreadable).toMatchObject({
        detail: { kind: "config", reason: "read" },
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
      expect(denied).toMatchObject({ detail: { kind: "config", reason: "read", file: broken } });
    });
  });
});
