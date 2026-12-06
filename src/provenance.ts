import type { ConfigScope } from "./config.ts";
import type { ValidationIssueReason } from "./errors.ts";

/** Config file and key that supplied an option value. */
export interface ConfigValueOrigin {
  readonly scope: ConfigScope;
  readonly file: string;
  readonly keyPath: readonly string[];
}

export type ValueSource =
  | { readonly kind: "option"; readonly flag: string; readonly count?: number }
  | {
      readonly kind: "positional";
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

export interface CommandSegmentExplanation {
  readonly commandPath: readonly string[];
  readonly values: readonly ValueExplanation[];
}

export type CommandExplanation = {
  readonly commandPath: readonly string[];
  readonly segments: readonly CommandSegmentExplanation[];
} & (
  | { readonly ok: true; readonly issues: readonly [] }
  | { readonly ok: false; readonly issues: readonly [ValidationIssue, ...ValidationIssue[]] }
);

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
    case "option":
      return source.count === undefined
        ? `cli ${source.flag}`
        : `cli ${source.flag} x${source.count}`;
    case "positional":
      return `cli position ${source.position}`;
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

/** Format the adopted values, sources, and shadowed candidates without writing output. */
export function renderExplanation(explanation: CommandExplanation): string {
  return explanation.segments
    .map((segment) => segmentText(segment.commandPath, segment.values))
    .join("\n\n");
}
