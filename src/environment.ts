import { assertValidCommandName, type AnyCommandDef } from "./command.ts";
import { kebabCase } from "./options.ts";
import {
  isArrayInput,
  isObjectInput,
  POSITIONALS_KEY,
  readArgInfo,
  schemaShape,
} from "./schema.ts";

const commandPaths = new WeakMap<AnyCommandDef, readonly string[] | undefined>();

export function registerCommandPath(
  command: AnyCommandDef,
  path: readonly string[] | undefined,
): void {
  commandPaths.set(command, path);
}

export function commandEnvPath(command: AnyCommandDef): readonly string[] | undefined {
  if (!commandPaths.has(command)) return command.name ? [command.name] : undefined;
  return commandPaths.get(command);
}

const ENV_PREFIX_PATTERN = /^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)*$/;

export interface RuntimeEnvNames {
  readonly output: string;
  readonly logLevel: string;
  readonly logFile: string;
  readonly logDir: string;
}

function envSegment(segment: string): string {
  return kebabCase(segment)
    .replaceAll(/[^A-Za-z0-9]+/g, "_")
    .toUpperCase();
}

export function assertValidEnvPrefix(prefix: unknown): string {
  if (typeof prefix !== "string" || !ENV_PREFIX_PATTERN.test(prefix)) {
    const display = typeof prefix === "string" ? `\`${prefix}\`` : String(prefix);
    throw new TypeError(
      `Invalid envPrefix ${display}; expected uppercase letters, digits, and single internal underscores starting with a letter`,
    );
  }
  return prefix;
}

export function commandEnvPrefix(name: string | undefined): string | undefined {
  if (name === undefined) return undefined;
  assertValidCommandName(name, "Command name");
  return envSegment(name);
}

export function runtimeEnvNames(prefix: string): RuntimeEnvNames {
  assertValidEnvPrefix(prefix);
  return {
    output: `${prefix}_OUTPUT`,
    logLevel: `${prefix}_LOG_LEVEL`,
    logFile: `${prefix}_LOG_FILE`,
    logDir: `${prefix}_LOG_DIR`,
  };
}

export function optionEnvNames(
  command: AnyCommandDef,
  path: readonly string[] | undefined,
): ReadonlyMap<string, string> {
  const names = new Map<string, string>();
  if (!command.args) return names;
  for (const [key, schema] of Object.entries(schemaShape(command.args))) {
    if (key === POSITIONALS_KEY) continue;
    if (isArrayInput(schema) || isObjectInput(schema)) continue;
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
): void {
  const rootPrefix = commandEnvPrefix(segments[0]?.path?.[0]);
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
