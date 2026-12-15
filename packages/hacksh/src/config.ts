import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { posix, win32, type PlatformPath } from "node:path";
import {
  assertUniqueConfigKeys,
  lookupConfigValue,
  type ConfigLayer,
  type ConfigScope,
  type LoadedConfig,
} from "@hacksh/parser";
import { HackshError } from "./errors.ts";
import { resolveAppPaths } from "./paths.ts";

export { assertUniqueConfigKeys, lookupConfigValue };
export type { ConfigLayer, ConfigScope, LoadedConfig };

export interface LoadConfigOptions {
  name: string;
  cwd?: string;
  env?: Readonly<Record<string, string | undefined>>;
  homeDir?: string;
  platform?: NodeJS.Platform;
}

function pathFor(platform: NodeJS.Platform): PlatformPath {
  return platform === "win32" ? win32 : posix;
}

function absoluteDirectory(pathImpl: PlatformPath, dir: string): string {
  if (typeof dir !== "string" || !pathImpl.isAbsolute(dir)) {
    throw new TypeError(`Directory must be an absolute path: ${dir}`);
  }
  return pathImpl.normalize(dir);
}

function isInside(pathImpl: PlatformPath, parent: string, child: string): boolean {
  const relative = pathImpl.relative(parent, child);
  return (
    relative === "" ||
    (relative !== ".." &&
      !relative.startsWith(`..${pathImpl.sep}`) &&
      !pathImpl.isAbsolute(relative))
  );
}

function isMissingFile(error: unknown): boolean {
  if (typeof error !== "object" || error === null || !("code" in error)) return false;
  return error.code === "ENOENT" || error.code === "ENOTDIR";
}

function jsonLocation(
  text: string,
  error: unknown,
): { line?: number; column?: number } | undefined {
  if (!(error instanceof SyntaxError)) return undefined;
  const match = /at position (\d+)(?: \(line (\d+) column (\d+)\))?/.exec(error.message);
  const position = match?.[1];
  if (position === undefined) return undefined;
  const reportedLine = match?.[2];
  const reportedColumn = match?.[3];
  if (reportedLine !== undefined && reportedColumn !== undefined) {
    return { line: Number(reportedLine), column: Number(reportedColumn) };
  }
  const index = Number(position);
  if (!Number.isInteger(index) || index < 0) return undefined;
  let line = 1;
  let column = 1;
  const end = Math.min(index, text.length);
  for (let cursor = 0; cursor < end; cursor += 1) {
    if (text[cursor] === "\n") {
      line += 1;
      column = 1;
    } else {
      column += 1;
    }
  }
  return { line, column };
}

async function readConfigDocument(file: string): Promise<Record<string, unknown> | undefined> {
  let text: string;
  try {
    text = await readFile(file, "utf8");
  } catch (error) {
    if (isMissingFile(error)) return undefined;
    throw new HackshError(`Cannot read config file: ${file}`, {
      kind: "config",
      file,
      reason: "read",
    });
  }

  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    throw new HackshError(`Invalid config file: ${file}`, {
      kind: "config",
      file,
      reason: "parse",
      ...jsonLocation(text, error),
    });
  }

  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new HackshError(`Config file must contain an object: ${file}`, {
      kind: "config",
      file,
      reason: "invalid-shape",
    });
  }
  return { ...value };
}

/** Load the nearest project `<name>.config.json` and user `config.json` without merging them. */
export function loadConfig(options: LoadConfigOptions): Promise<LoadedConfig> {
  const platform = options.platform ?? process.platform;
  const pathImpl = pathFor(platform);
  const cwd = absoluteDirectory(pathImpl, options.cwd ?? process.cwd());
  const home = absoluteDirectory(pathImpl, options.homeDir ?? homedir());
  const paths = resolveAppPaths({
    name: options.name,
    env: options.env,
    homeDir: home,
    platform,
  });
  return loadConfigLayers(pathImpl, options.name, cwd, home, paths.config);
}

async function loadConfigLayers(
  pathImpl: PlatformPath,
  name: string,
  cwd: string,
  home: string,
  userDirectory: string,
): Promise<LoadedConfig> {
  const layers: ConfigLayer[] = [];
  const projectName = `${name}.config.json`;
  const bounded = isInside(pathImpl, home, cwd);
  let current = cwd;
  for (;;) {
    const file = pathImpl.join(current, projectName);
    const data = await readConfigDocument(file);
    if (data !== undefined) {
      layers.push({ scope: "project", file, data });
      break;
    }
    if (bounded && pathImpl.relative(home, current) === "") break;
    const parent = pathImpl.dirname(current);
    if (parent === current) break;
    current = parent;
  }

  const file = pathImpl.join(userDirectory, "config.json");
  const data = await readConfigDocument(file);
  if (data !== undefined) layers.push({ scope: "user", file, data });
  return { layers };
}
