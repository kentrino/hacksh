import type { AnyCommandDef } from "./command.ts";
import { assertUniqueConfigKeys, type ConfigScope, type LoadedConfig } from "./config.ts";
import { assertUniqueEnvNames } from "./environment.ts";
import type { HackshIssue, ValidationIssueReason } from "./errors.ts";
import {
  settleCommandArgs,
  tokenizeCommandArgs,
  type ParseArgsOptions,
  type TokenizedCommandArgs,
} from "./parser.ts";

export type { ParseArgsOptions } from "./parser.ts";

/** Config file and key that supplied an option value. */
export interface ConfigValueOrigin {
  readonly scope: ConfigScope;
  readonly file: string;
  readonly keyPath: readonly string[];
}

export type ValueSource =
  | { readonly kind: "cli"; readonly flag: string; readonly count?: number }
  | {
      readonly kind: "cli";
      /** 1-based position among positional CLI arguments. */
      readonly position: number;
    }
  | { readonly kind: "env"; readonly name: string }
  | ({ readonly kind: "config" } & ConfigValueOrigin)
  | { readonly kind: "default" };

export interface ShadowedValue {
  readonly source: ValueSource;
  readonly value?: unknown;
  readonly redacted?: true;
}

interface ValueExplanationBase {
  readonly name: string;
  readonly kind: "option" | "argument";
  readonly flag?: string;
  readonly shadowed: readonly ShadowedValue[];
}

/**
 * An unset field has no source or value. A set or default field has a source
 * and either a value or `redacted: true`. A missing input value is `undefined`.
 */
export type ValueExplanation = ValueExplanationBase &
  (
    | {
        readonly status: "unset";
        readonly source?: never;
        readonly value?: never;
        readonly redacted?: never;
      }
    | {
        readonly status: "set" | "default";
        readonly source: ValueSource;
        readonly value: unknown;
        readonly redacted?: never;
      }
    | {
        readonly status: "set" | "default";
        readonly source: ValueSource;
        readonly redacted: true;
        readonly value?: never;
      }
  );

export interface ArgsExplanation {
  readonly ok: boolean;
  readonly commandPath: readonly string[];
  readonly values: readonly ValueExplanation[];
  readonly issues: readonly ValidationIssue[];
}

export interface CommandSegmentExplanation {
  readonly commandPath: readonly string[];
  readonly values: readonly ValueExplanation[];
}

export interface CommandExplanation {
  readonly ok: boolean;
  readonly commandPath: readonly string[];
  readonly segments: readonly CommandSegmentExplanation[];
  readonly issues: readonly ValidationIssue[];
}

/** A validation failure safe to serialize. Zod's raw input is not included. */
export interface ValidationIssue {
  /** Human-readable label. Use the structured fields to identify the target and origin. */
  readonly arg: string;
  readonly message: string;
  readonly reason?: ValidationIssueReason;
  readonly option?: string;
  readonly positional?: number;
  readonly env?: string;
  /** Config file and key that supplied the value. */
  readonly config?: ConfigValueOrigin;
  /** 1-based index of the invalid element in a repeated option. */
  readonly index?: number;
}

export interface ResolvedCandidate {
  readonly source: ValueSource;
  readonly value?: unknown;
  readonly hasValue: boolean;
}

export interface ResolvedField {
  readonly key: string;
  readonly name: string;
  readonly kind: "option" | "argument";
  readonly flag?: string;
  readonly secret: boolean;
  readonly candidates: readonly ResolvedCandidate[];
}

function publicIssue(issue: HackshIssue): ValidationIssue {
  return {
    arg: issue.arg,
    message: issue.message,
    ...(issue.reason === undefined ? {} : { reason: issue.reason }),
    ...(issue.option === undefined ? {} : { option: issue.option }),
    ...(issue.positional === undefined ? {} : { positional: issue.positional }),
    ...(issue.env === undefined ? {} : { env: issue.env }),
    ...(issue.config === undefined ? {} : { config: issue.config }),
    ...(issue.index === undefined ? {} : { index: issue.index }),
  };
}

function publishShadow(secret: boolean, item: ResolvedCandidate): ShadowedValue {
  if (!item.hasValue) return { source: item.source };
  if (secret) return { source: item.source, redacted: true };
  return { source: item.source, value: item.value };
}

function publishField(field: ResolvedField): ValueExplanation {
  const [adopted, ...rest] = field.candidates;
  const base: ValueExplanationBase = {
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

export async function explainResolvedArgs(
  command: AnyCommandDef,
  tokenized: TokenizedCommandArgs,
  env: Readonly<Record<string, string | undefined>> | undefined,
  envPath: readonly string[] | undefined,
  config: LoadedConfig | undefined,
): Promise<{
  readonly values: readonly ValueExplanation[];
  readonly issues: readonly ValidationIssue[];
}> {
  const settled = await settleCommandArgs(command, tokenized, env, envPath, config);
  return {
    values: settled.fields.map(publishField),
    issues: settled.issues.map(publicIssue),
  };
}

/**
 * Explain one command segment.
 * This does not route subcommands and does not read config files.
 * Environment variables are read only when `options.env` is provided.
 */
export async function explainArgs(
  command: AnyCommandDef,
  argv: readonly string[],
  options?: ParseArgsOptions,
): Promise<ArgsExplanation> {
  const envPath = command.name ? [command.name] : undefined;
  if (options?.env !== undefined) {
    assertUniqueEnvNames([{ command, path: envPath }], { reserveRuntimeEnv: false });
  }
  if (options?.config !== undefined) assertUniqueConfigKeys(command);
  const explained = await explainResolvedArgs(
    command,
    tokenizeCommandArgs(command, argv),
    options?.env,
    envPath,
    options?.config,
  );
  return {
    ok: explained.issues.length === 0,
    commandPath: envPath ?? [],
    values: explained.values,
    issues: explained.issues,
  };
}

function formatLiteral(value: unknown): string {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean" || typeof value === "bigint") {
    return value.toString();
  }
  if (value === null) return "null";
  try {
    return JSON.stringify(value) ?? "undefined";
  } catch {
    return "[Unserializable]";
  }
}

function formatSource(source: ValueSource): string {
  switch (source.kind) {
    case "cli":
      if ("position" in source) return `cli position ${source.position}`;
      return source.count === undefined
        ? `cli ${source.flag}`
        : `cli ${source.flag} x${source.count}`;
    case "env":
      return `env ${source.name}`;
    case "config":
      return `${source.scope} ${source.file} ${source.keyPath.join(".")}`;
    case "default":
      return "default";
  }
}

function shownValue(field: { readonly redacted?: true; readonly value?: unknown }): string {
  if (field.redacted) return "[REDACTED]";
  if (field.value === undefined) return "(missing)";
  return formatLiteral(field.value);
}

function fieldLines(field: ValueExplanation): string[] {
  const label = field.kind === "option" ? (field.flag ?? field.name) : field.name;
  const text =
    field.status === "unset" ? "(unset)" : `${shownValue(field)}  ${formatSource(field.source)}`;
  const lines = [`  ${label}  ${text}`];
  if (field.shadowed.length === 0) return lines;
  lines.push("    shadowed:");
  for (const shadow of field.shadowed) {
    lines.push(`      ${formatSource(shadow.source)}  ${shownValue(shadow)}`);
  }
  return lines;
}

function segmentText(commandPath: readonly string[], values: readonly ValueExplanation[]): string {
  const header = commandPath.length > 0 ? commandPath.join(" ") : "(root)";
  return [header, ...values.flatMap(fieldLines)].join("\n");
}

export function renderProvenance(explanation: ArgsExplanation | CommandExplanation): string {
  if ("segments" in explanation) {
    return explanation.segments
      .map((segment) => segmentText(segment.commandPath, segment.values))
      .join("\n\n");
  }
  return segmentText(explanation.commandPath, explanation.values);
}
