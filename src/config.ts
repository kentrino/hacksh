import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { posix, win32, type PlatformPath } from "node:path";
import type { AnyCommandDef } from "./command.ts";
import { HackshConfigError } from "./errors.ts";
import { kebabCase } from "./options.ts";
import { resolveAppPaths } from "./paths.ts";
import { optionConfigKey, POSITIONALS_KEY, schemaShape } from "./schema.ts";

export type ConfigScope = "project" | "user";

export interface ConfigLayer {
  readonly scope: ConfigScope;
  readonly file: string;
  readonly data: Readonly<Record<string, unknown>>;
}

export interface LoadedConfig {
  readonly layers: readonly ConfigLayer[];
}

export interface ConfigLoaderContext {
  readonly path: string;
  readonly read: () => Promise<string>;
}

type MaybePromise<T> = T | Promise<T>;

export type ConfigLoader = (context: ConfigLoaderContext) => MaybePromise<unknown>;

export interface LoadConfigOptions {
  name: string;
  cwd?: string;
  env?: Readonly<Record<string, string | undefined>>;
  homeDir?: string;
  platform?: NodeJS.Platform;
  loaders?: Readonly<Record<string, ConfigLoader>>;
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

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function isMissingFile(error: unknown): boolean {
  if (typeof error !== "object" || error === null || !("code" in error)) return false;
  return error.code === "ENOENT" || error.code === "ENOTDIR";
}

function fileExtension(file: string): string {
  const slash = Math.max(file.lastIndexOf("/"), file.lastIndexOf("\\"));
  const base = slash === -1 ? file : file.slice(slash + 1);
  const dot = base.lastIndexOf(".");
  if (dot <= 0) return "";
  return base.slice(dot);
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

function configExtensions(
  loaders: Readonly<Record<string, ConfigLoader>> | undefined,
): readonly string[] {
  const extras: string[] = [];
  for (const key of Object.keys(loaders ?? {})) {
    if (!key.startsWith(".") || key === "." || key.includes("/") || key.includes("\\")) {
      throw new TypeError(`Config loader extension \`${key}\` must start with a dot`);
    }
    if (key === ".json" || extras.includes(key)) continue;
    extras.push(key);
  }
  return [".json", ...extras];
}

function projectFileNames(name: string, extensions: readonly string[]): readonly string[] {
  const names: string[] = [];
  for (const extension of extensions)
    names.push(`${name}.config${extension}`, `.${name}rc${extension}`);
  return names;
}

async function readConfigDocument(
  file: string,
  loaders: Readonly<Record<string, ConfigLoader>> | undefined,
): Promise<{ found: false } | { found: true; data: Record<string, unknown> }> {
  let text: string;
  try {
    text = await readFile(file, "utf8");
  } catch (error) {
    if (isMissingFile(error)) return { found: false };
    throw new HackshConfigError(file, "read", `Cannot read config file: ${file}`);
  }

  const ext = fileExtension(file);
  let value: unknown;
  try {
    const loader = loaders?.[ext];
    if (ext === ".json" && loader === undefined) value = JSON.parse(text);
    else if (loader === undefined) {
      throw new HackshConfigError(file, "parse", `Invalid config file: ${file}`);
    } else {
      value = await loader({ path: file, read: () => Promise.resolve(text) });
    }
  } catch (error) {
    if (error instanceof HackshConfigError) throw error;
    throw new HackshConfigError(
      file,
      "parse",
      `Invalid config file: ${file}`,
      jsonLocation(text, error),
    );
  }

  if (!isPlainObject(value)) {
    throw new HackshConfigError(
      file,
      "invalid-shape",
      `Config file must contain an object: ${file}`,
    );
  }
  return { found: true, data: { ...value } };
}

async function firstDocument(
  pathImpl: PlatformPath,
  directory: string,
  names: readonly string[],
  loaders: Readonly<Record<string, ConfigLoader>> | undefined,
): Promise<{ file: string; data: Record<string, unknown> } | undefined> {
  for (const name of names) {
    const file = pathImpl.join(directory, name);
    const document = await readConfigDocument(file, loaders);
    if (document.found) return { file, data: document.data };
  }
  return undefined;
}

/** Load the nearest project config and the user config without merging them. */
export function loadConfig(options: LoadConfigOptions): Promise<LoadedConfig> {
  const platform = options.platform ?? process.platform;
  const pathImpl = pathFor(platform);
  const env = options.env ?? process.env;
  const cwd = absoluteDirectory(pathImpl, options.cwd ?? process.cwd());
  const home = absoluteDirectory(pathImpl, options.homeDir ?? homedir());
  const extensions = configExtensions(options.loaders);
  const paths = resolveAppPaths({
    name: options.name,
    env,
    homeDir: home,
    platform,
  });
  return loadConfigLayers(
    pathImpl,
    options.name,
    cwd,
    home,
    paths.config,
    extensions,
    options.loaders,
  );
}

async function loadConfigLayers(
  pathImpl: PlatformPath,
  name: string,
  cwd: string,
  home: string,
  userDirectory: string,
  extensions: readonly string[],
  loaders: Readonly<Record<string, ConfigLoader>> | undefined,
): Promise<LoadedConfig> {
  const layers: ConfigLayer[] = [];
  const bounded = isInside(pathImpl, home, cwd);
  let current = cwd;
  for (;;) {
    const project = await firstDocument(
      pathImpl,
      current,
      projectFileNames(name, extensions),
      loaders,
    );
    if (project) {
      layers.push({ scope: "project", file: project.file, data: project.data });
      break;
    }
    if (bounded && pathImpl.relative(home, current) === "") break;
    const parent = pathImpl.dirname(current);
    if (parent === current) break;
    current = parent;
  }

  const user = await firstDocument(
    pathImpl,
    userDirectory,
    extensions.map((extension) => `config${extension}`),
    loaders,
  );
  if (user) layers.push({ scope: "user", file: user.file, data: user.data });
  return { layers };
}

export function isLoadedConfig(value: object): value is LoadedConfig {
  return "layers" in value && Array.isArray(value.layers);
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
