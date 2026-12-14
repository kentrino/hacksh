import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { posix, win32, type PlatformPath } from "node:path";
import type { ConfigScope } from "@hacksh/printer";
import { kebabCase, optionConfigKey, POSITIONALS_KEY, schemaShape } from "@hacksh/schema";
import type { AnyCommandDef } from "./command.ts";
import { HackshConfigError } from "./errors.ts";
import { resolveAppPaths } from "./paths.ts";

export type { ConfigScope };

export interface ConfigLayer {
  readonly scope: ConfigScope;
  readonly file: string;
  readonly data: Readonly<Record<string, unknown>>;
}

export interface LoadedConfig {
  readonly layers: readonly ConfigLayer[];
}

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
    throw new HackshConfigError(`Cannot read config file: ${file}`, { file, reason: "read" });
  }

  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    throw new HackshConfigError(`Invalid config file: ${file}`, {
      file,
      reason: "parse",
      ...jsonLocation(text, error),
    });
  }

  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new HackshConfigError(`Config file must contain an object: ${file}`, {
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

export function lookupConfigValue(
  data: Readonly<Record<string, unknown>>,
  keyPath: readonly string[],
): { readonly found: true; readonly value: unknown } | { readonly found: false } {
  let current: unknown = data;
  for (const segment of keyPath) {
    if (typeof current !== "object" || current === null || Array.isArray(current)) {
      return { found: false };
    }
    if (!Object.hasOwn(current, segment)) return { found: false };
    current = (current as Record<string, unknown>)[segment];
  }
  if (current === undefined) return { found: false };
  return { found: true, value: current };
}

function samePath(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((segment, index) => segment === right[index]);
}

function isStrictPrefix(prefix: readonly string[], path: readonly string[]): boolean {
  return prefix.length < path.length && prefix.every((segment, index) => segment === path[index]);
}

function optionLabel(commandPath: readonly string[], key: string): string {
  const flag = `--${kebabCase(key)}`;
  const command = commandPath.join(" ");
  return command ? `${command} ${flag}` : flag;
}

interface ConfigSite {
  readonly keyPath: readonly string[];
  readonly label: string;
  readonly commandPath: readonly string[];
}

function walkConfigSites(
  command: AnyCommandDef,
  path: readonly string[] | undefined,
  sites: ConfigSite[],
  subcommands: { path: readonly string[]; label: string }[],
): void {
  const commandPath = (path ?? []).slice(1);
  if (commandPath.length > 0) {
    subcommands.push({ path: commandPath, label: commandPath.join(" ") });
  }
  if (command.args) {
    for (const [key, schema] of Object.entries(schemaShape(command.args))) {
      if (key === POSITIONALS_KEY) continue;
      const keyPath = optionConfigKey(key, schema, path);
      if (keyPath === undefined) continue;
      sites.push({ keyPath, commandPath, label: optionLabel(commandPath, key) });
    }
  }
  for (const [key, child] of Object.entries(command.subCommands ?? {})) {
    walkConfigSites(child, path === undefined ? undefined : [...path, key], sites, subcommands);
  }
}

function belongsToSubcommand(
  commandPath: readonly string[],
  subcommand: readonly string[],
): boolean {
  return samePath(commandPath, subcommand) || isStrictPrefix(subcommand, commandPath);
}

/** Reject duplicate config keys and keys that occupy a subcommand namespace. */
export function assertUniqueConfigKeys(root: AnyCommandDef): void {
  const sites: ConfigSite[] = [];
  const subcommands: { path: readonly string[]; label: string }[] = [];
  walkConfigSites(root, root.name ? [root.name] : undefined, sites, subcommands);
  const owners = new Map<string, ConfigSite>();
  for (const site of sites) {
    const text = site.keyPath.join(".");
    const previous = owners.get(JSON.stringify(site.keyPath));
    if (previous) {
      throw new TypeError(
        `Config key \`${text}\` is used by both \`${previous.label}\` and \`${site.label}\``,
      );
    }
    for (const subcommand of subcommands) {
      const claimsNamespace =
        samePath(site.keyPath, subcommand.path) ||
        isStrictPrefix(site.keyPath, subcommand.path) ||
        (isStrictPrefix(subcommand.path, site.keyPath) &&
          !belongsToSubcommand(site.commandPath, subcommand.path));
      if (claimsNamespace) {
        throw new TypeError(
          `Config key \`${text}\` for \`${site.label}\` conflicts with subcommand \`${subcommand.label}\``,
        );
      }
    }
    for (const other of owners.values()) {
      if (
        isStrictPrefix(other.keyPath, site.keyPath) ||
        isStrictPrefix(site.keyPath, other.keyPath)
      ) {
        throw new TypeError(
          `Config key \`${text}\` for \`${site.label}\` conflicts with config key \`${other.keyPath.join(".")}\` for \`${other.label}\``,
        );
      }
    }
    owners.set(JSON.stringify(site.keyPath), site);
  }
}
