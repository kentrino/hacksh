import { assertValidCommandName, type AnyCommandDef } from "./command.ts";
import { kebabCase } from "./options.ts";
import { runtimeEnvNames } from "./runtime-env.ts";
import { namedOptionForm, POSITIONALS_KEY, readArgInfo, schemaShape } from "./schema.ts";

const commandPaths = new WeakMap<AnyCommandDef, readonly string[] | undefined>();
const commandAncestors = new WeakMap<AnyCommandDef, readonly AnyCommandDef[]>();

export function registerCommandPath(
  command: AnyCommandDef,
  path: readonly string[] | undefined,
): void {
  commandPaths.set(command, path);
}

/**
 * Copy a child the same way runtime routing does.
 * `parentEnvPath` is `commandEnvPath(parent)`. The copy receives `name ?? key`, inherited
 * `allowUnknownArgs`, a registered env path, and the ancestor chain used by help.
 * The caller's child object is left unchanged.
 */
export function descendCommand(
  parent: AnyCommandDef,
  key: string,
  child: AnyCommandDef,
  parentEnvPath: readonly string[] | undefined,
): AnyCommandDef {
  const descended: AnyCommandDef = {
    ...child,
    name: child.name ?? key,
    allowUnknownArgs: child.allowUnknownArgs ?? parent.allowUnknownArgs,
  };
  registerCommandPath(descended, parentEnvPath === undefined ? undefined : [...parentEnvPath, key]);
  const ancestors = commandAncestors.get(parent) ?? [];
  commandAncestors.set(descended, [...ancestors, parent]);
  return descended;
}

/** Ancestors recorded for a command copy produced by `descendCommand`. Empty otherwise. */
export function commandAncestorsOf(command: AnyCommandDef): readonly AnyCommandDef[] {
  return commandAncestors.get(command) ?? [];
}

export function commandEnvPath(command: AnyCommandDef): readonly string[] | undefined {
  if (!commandPaths.has(command)) return command.name ? [command.name] : undefined;
  return commandPaths.get(command);
}

function envSegment(segment: string): string {
  return kebabCase(segment)
    .replaceAll(/[^A-Za-z0-9]+/g, "_")
    .toUpperCase();
}

export function commandEnvPrefix(name: string | undefined): string | undefined {
  if (name === undefined) return undefined;
  assertValidCommandName(name, "Command name");
  return envSegment(name);
}

export function optionEnvNames(
  command: AnyCommandDef,
  path: readonly string[] | undefined,
): ReadonlyMap<string, string> {
  const names = new Map<string, string>();
  if (!command.args) return names;
  for (const [key, schema] of Object.entries(schemaShape(command.args))) {
    if (key === POSITIONALS_KEY) continue;
    const form = namedOptionForm(schema);
    if (form === undefined || form.repeatable || form.json) continue;
    const configured = readArgInfo(schema).env;
    if (configured === false) continue;
    if (typeof configured === "string") {
      names.set(key, configured);
      continue;
    }
    if (path === undefined || path.length === 0) continue;
    names.set(key, [...path, key].map(envSegment).join("_"));
  }
  return names;
}

function envOptionLabel(path: readonly string[] | undefined, key: string): string {
  const flag = `--${kebabCase(key)}`;
  const command = path?.slice(1).join(" ");
  return command ? `${command} ${flag}` : flag;
}

export function assertUniqueEnvNames(
  segments: readonly {
    command: AnyCommandDef;
    path: readonly string[] | undefined;
  }[],
  options: { readonly reserveRuntimeEnv?: boolean } = {},
): void {
  const rootPrefix =
    options.reserveRuntimeEnv === false ? undefined : commandEnvPrefix(segments[0]?.path?.[0]);
  const reserved =
    rootPrefix === undefined ? undefined : new Set(Object.values(runtimeEnvNames(rootPrefix)));
  const owners = new Map<string, string>();
  for (const segment of segments) {
    for (const [key, envName] of optionEnvNames(segment.command, segment.path)) {
      const label = envOptionLabel(segment.path, key);
      if (reserved?.has(envName)) {
        throw new TypeError(
          `Environment variable \`${envName}\` for \`${label}\` conflicts with built-in runtime variable \`${envName}\`; use .meta({ env: false }) or an explicit env name`,
        );
      }
      const previous = owners.get(envName);
      if (previous !== undefined) {
        throw new TypeError(
          `Environment variable \`${envName}\` is used by both \`${previous}\` and \`${label}\``,
        );
      }
      owners.set(envName, label);
    }
  }
}

export function readEnvValue(
  env: Readonly<Record<string, string | undefined>>,
  name: string,
): string | undefined {
  try {
    const value = env[name];
    return typeof value === "string" ? value : undefined;
  } catch {
    return undefined;
  }
}
