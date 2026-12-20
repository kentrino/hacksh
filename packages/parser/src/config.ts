import type { ConfigScope } from "@hacksh/errors";
import { kebabCase, optionConfigKey, POSITIONALS_KEY, schemaShape } from "@hacksh/schema";
import type { AnyCommandSpec } from "./command.ts";

export type { ConfigScope };

export interface ConfigLayer {
  readonly scope: ConfigScope;
  readonly file: string;
  readonly data: Readonly<Record<string, unknown>>;
}

export interface LoadedConfig {
  readonly layers: readonly ConfigLayer[];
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
  command: AnyCommandSpec,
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
export function assertUniqueConfigKeys(root: AnyCommandSpec): void {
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
