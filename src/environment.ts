import { assertValidCommandName, type AnyCommandDef } from "./command.ts";
import { kebabCase } from "./options.ts";
import { runtimeEnvNames } from "./runtime-env.ts";
import { namedOptionForm, POSITIONALS_KEY, readArgInfo, schemaShape } from "./schema.ts";

export function commandEnvPath(
  rootName: string | undefined,
  commandPath: readonly string[],
): readonly string[] | undefined {
  return rootName ? [rootName, ...commandPath] : undefined;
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
    if (namedOptionForm(schema) !== "single") continue;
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
    return typeof value === "string" && value !== "" ? value : undefined;
  } catch {
    return undefined;
  }
}
