import {
  assertUniqueConfigKeys,
  commandEnvPath,
  settleCommandArgs,
  type CommandExplanation,
  type LoadedConfig,
  type ResolvedCandidate,
  type ResolvedField,
  type ShadowedValue,
  type ValueExplanation,
} from "@hacksh/parser";
import type { ArgsSchema } from "@hacksh/schema";
import type { AnyCommandDef, RootCommandDef } from "./command.ts";
import { loadConfig } from "@hacksh/config";
import type { ValidationIssue } from "./errors.ts";
import { resolveCommand } from "./route.ts";
import type { ConfigRunOptions, ExplainCommandOptions } from "./run.ts";

export async function invocationConfig(
  root: AnyCommandDef,
  env: Readonly<Record<string, string | undefined>>,
  location: ConfigRunOptions,
): Promise<LoadedConfig | undefined> {
  const config = location.config;
  if (config === undefined || config === false) return undefined;
  assertUniqueConfigKeys(root);
  if (config !== true) {
    if (typeof config !== "object" || config === null || Array.isArray(config)) {
      throw new TypeError("Expected a config search options object or loaded config");
    }
    if ("layers" in config) {
      if (!Array.isArray(config.layers)) {
        throw new TypeError("Loaded config must contain a layers array");
      }
      return config;
    }
    if (config.cwd !== undefined && typeof config.cwd !== "string") {
      throw new TypeError("Config option `cwd` must be a string");
    }
  }
  return loadConfig({
    name: root.name!,
    cwd: config === true ? undefined : config.cwd,
    env,
    homeDir: location.homeDir,
    platform: location.platform,
  });
}

function publishShadow(secret: boolean, item: ResolvedCandidate): ShadowedValue {
  if (!item.hasValue) return { source: item.source };
  if (secret) return { source: item.source, redacted: true };
  return { source: item.source, value: item.value };
}

function publishField(field: ResolvedField): ValueExplanation {
  const [adopted, ...rest] = field.candidates;
  const base = {
    name: field.name,
    kind: field.kind,
    ...(field.flag === undefined ? {} : { flag: field.flag }),
    shadowed: rest.map((item) => publishShadow(field.secret, item)),
  };
  if (adopted === undefined) return { ...base, status: "unset" };
  const source = adopted.source;
  const status = source.kind === "default" ? "default" : "set";
  if (field.secret && adopted.hasValue) return { ...base, status, source, redacted: true };
  return { ...base, status, source, value: adopted.value };
}

/**
 * Explain a routed invocation without calling `run`, prompting, or writing output.
 * Config loads with the same rules as `runCommand`. Validation returns `ok: false`.
 */
export async function explainCommand(
  root: RootCommandDef<ArgsSchema, Record<string, any>, any, any>,
  argv: readonly string[],
  options?: ExplainCommandOptions,
): Promise<CommandExplanation> {
  const env = options?.env ?? process.env;
  const resolved = resolveCommand(root, argv);
  const loadedConfig = await invocationConfig(root, env, options ?? {});
  const segments: CommandExplanation["segments"][number][] = [];
  const issues: ValidationIssue[] = [];
  for (const [index, segment] of resolved.segments.entries()) {
    const commandPath = resolved.commandPath.slice(0, index);
    const isTerminal = index === resolved.segments.length - 1;
    const settled = await settleCommandArgs(segment.command, segment.tokenized, {
      sources: {
        env,
        envPath: commandEnvPath(root.name, commandPath),
        config: loadedConfig,
      },
      allowUnknownArgs: segment.allowUnknownArgs,
      includePositionals: isTerminal,
      ancestors: index === 0 ? [] : [root],
      builtins: { help: true, version: index === 0 && root.version !== undefined },
    });
    segments.push({
      commandPath,
      values: settled.fields.map(publishField),
    });
    issues.push(...settled.issues);
  }
  const { commandPath } = resolved;
  const [firstIssue, ...remainingIssues] = issues;
  return firstIssue === undefined
    ? { ok: true, commandPath, segments, issues: [] }
    : { ok: false, commandPath, segments, issues: [firstIssue, ...remainingIssues] };
}
