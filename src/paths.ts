import { homedir } from "node:os";
import { posix, win32, type PlatformPath } from "node:path";

export interface AppPaths {
  readonly config: string;
  readonly cache: string;
  readonly data: string;
  readonly state: string;
}

export interface ResolveAppPathsOptions {
  name: string;
  /** App directory environment variables. Defaults to `process.env` when omitted. */
  env?: Record<string, string | undefined>;
  platform?: NodeJS.Platform;
  /** Home directory for fallback paths. Defaults to `os.homedir()`. */
  homeDir?: string;
}

function pathFor(platform: NodeJS.Platform): PlatformPath {
  return platform === "win32" ? win32 : posix;
}

function validateAppName(name: string): string {
  if (typeof name !== "string" || name.trim() === "" || /\s/.test(name)) {
    throw new TypeError("App name must be a non-empty string without whitespace");
  }
  if (
    name.includes("/") ||
    name.includes("\\") ||
    name.includes("\0") ||
    name === "." ||
    name === ".."
  ) {
    throw new TypeError(`App name \`${name}\` cannot contain a path separator`);
  }
  return name;
}

function absoluteEnv(pathImpl: PlatformPath, value: string | undefined): string | undefined {
  return typeof value === "string" && pathImpl.isAbsolute(value) ? value : undefined;
}

/** Resolve config, cache, data, and state directories without touching the filesystem. */
export function resolveAppPaths(options: ResolveAppPathsOptions): AppPaths {
  const name = validateAppName(options.name);
  const platform = options.platform ?? process.platform;
  const pathImpl = pathFor(platform);
  const env = options.env ?? process.env;
  let homeDir = options.homeDir;
  const fromHome = (...parts: string[]): string => {
    homeDir ??= homedir();
    if (!pathImpl.isAbsolute(homeDir)) {
      throw new TypeError("homeDir must be an absolute path to resolve app directories");
    }
    return pathImpl.join(homeDir, ...parts);
  };
  const xdg = (key: string): string | undefined => absoluteEnv(pathImpl, env[key]);
  const configBase = xdg("XDG_CONFIG_HOME");
  const cacheBase = xdg("XDG_CACHE_HOME");
  const dataBase = xdg("XDG_DATA_HOME");
  const stateBase = xdg("XDG_STATE_HOME");

  if (platform === "win32") {
    const roaming = absoluteEnv(pathImpl, env.APPDATA) ?? fromHome("AppData", "Roaming");
    const local = absoluteEnv(pathImpl, env.LOCALAPPDATA) ?? fromHome("AppData", "Local");
    return {
      config: pathImpl.join(configBase ?? roaming, name),
      cache: cacheBase ? pathImpl.join(cacheBase, name) : pathImpl.join(local, name, "cache"),
      data: dataBase ? pathImpl.join(dataBase, name) : pathImpl.join(local, name, "data"),
      state: stateBase ? pathImpl.join(stateBase, name) : pathImpl.join(local, name, "state"),
    };
  }

  return {
    config: pathImpl.join(configBase ?? fromHome(".config"), name),
    cache: pathImpl.join(cacheBase ?? fromHome(".cache"), name),
    data: pathImpl.join(dataBase ?? fromHome(".local", "share"), name),
    state: pathImpl.join(stateBase ?? fromHome(".local", "state"), name),
  };
}
