import type { $ZodIssue } from "zod/v4/core";
import type { AnyCommandDef } from "./command.ts";
import type { ExecFailure } from "./exec.ts";
import type { ConfigValueOrigin } from "./provenance.ts";

export type HackshUsageErrorReason =
  | "unknown-command"
  | "missing-command"
  | "invalid-arguments"
  | "invalid-environment";

export interface HackshUsageErrorOptions extends ErrorOptions {
  command?: AnyCommandDef;
  reason?: HackshUsageErrorReason | (string & {});
  commandPath?: readonly string[];
  token?: string;
  candidates?: readonly string[];
}

/**
 * Where a usage failure happened.
 * hacksh sets these fields. They do not include the command object.
 */
export interface UsageErrorRoute {
  commandPath: readonly string[];
  /** Unknown command token. Set for `unknown-command` only. */
  token?: string;
  /** Visible subcommand keys. Hidden commands are omitted. */
  candidates?: readonly string[];
}

export type ValidationIssueReason =
  | "missing-value"
  | "unexpected-value"
  | "invalid-boolean"
  | "unexpected-argument"
  | "missing-argument"
  | "invalid-value"
  | "invalid-json"
  | "duplicate-option";

/** One validation failure. */
export interface ValidationIssue {
  /** Human-readable label. Use the structured fields to identify the target and origin. */
  readonly arg: string;
  readonly message: string;
  readonly reason: ValidationIssueReason;
  /** Kebab-case option name. Matches `options[].name` from `summarizeUsage`. */
  readonly option?: string;
  /** 1-based position of the argument slot in `summarizeUsage().arguments`. */
  readonly positional?: number;
  /** Environment variable that supplied the value. */
  readonly env?: string;
  /** Config file and key that supplied the value. */
  readonly config?: ConfigValueOrigin;
  /** 1-based index of the invalid element in a repeated option. */
  readonly index?: number;
  /** Zod-specific details outside the stable contract. Omitted from error summaries. */
  readonly zod?: $ZodIssue;
}

export interface HackshValidationErrorOptions extends Omit<HackshUsageErrorOptions, "reason"> {
  issues: readonly ValidationIssue[];
}

/** An expected CLI failure that runMain reports; application errors can extend this class. */
export class HackshError extends Error {
  constructor(message?: string, options?: ErrorOptions) {
    super(message, options);
    this.name = new.target.name;
  }
}

export class HackshUsageError extends HackshError {
  readonly command?: AnyCommandDef;
  readonly reason?: HackshUsageErrorReason | (string & {});
  /** Present when the command path is known. */
  readonly route?: UsageErrorRoute;

  constructor(message: string, options: HackshUsageErrorOptions = {}) {
    super(message, options);
    if (options.command !== undefined) this.command = options.command;
    if (options.reason !== undefined) this.reason = options.reason;
    if (options.commandPath !== undefined) {
      this.route = {
        commandPath: options.commandPath,
        ...(options.token === undefined ? {} : { token: options.token }),
        ...(options.candidates === undefined ? {} : { candidates: options.candidates }),
      };
    }
  }
}

export class HackshValidationError extends HackshUsageError {
  readonly issues: readonly ValidationIssue[];

  constructor(message: string, options: HackshValidationErrorOptions) {
    const { issues, ...usageOptions } = options;
    super(message, { ...usageOptions, reason: "invalid-arguments" });
    this.issues = issues;
  }
}

export function attachUsageCommand(
  error: HackshUsageError,
  command: AnyCommandDef,
  commandPath: readonly string[],
): void {
  if (error.command !== undefined && error.command !== command) return;
  // An explicit path already selects the usage to report. Filling `command`
  // with the running command makes the two disagree, and reporting then
  // prints that command as a standalone root.
  if (error.route !== undefined) return;
  if (error.command === undefined) Object.assign(error, { command });
  Object.assign(error, { route: { commandPath: [...commandPath] } });
}

export type PromptKind = "select" | "autocomplete" | "confirm" | "text" | "wait";

export type HackshPromptErrorReason =
  | "non-interactive"
  | "cancelled"
  | "aborted"
  | "eof"
  | "overlapping"
  | "invalid-options"
  | "input-error"
  | "printer-error";

export interface PromptErrorDetails {
  kind: PromptKind;
  message: string;
  choices?: readonly string[];
}

export interface HackshPromptErrorOptions extends ErrorOptions {
  reason: HackshPromptErrorReason;
  prompt: PromptErrorDetails;
}

export type StdinErrorReason =
  | "tty"
  | "empty"
  | "invalid-json"
  | "invalid-value"
  | "consumed"
  | "overlapping"
  | "aborted"
  | "input-error";

/** One schema failure from `stdin.readJson` or `stdin.readJsonLines`. */
export interface StdinIssue {
  message: string;
  path?: readonly PropertyKey[];
  code?: string;
}

export interface StdinIssueSummary {
  readonly message: string;
  readonly path?: readonly (string | number)[];
  readonly code?: string;
}

export interface HackshStdinErrorOptions extends ErrorOptions {
  reason: StdinErrorReason;
  /** 1-based line number for a JSON Lines failure. */
  line?: number;
  issues?: readonly StdinIssue[];
}

export type ConfigErrorReason = "read" | "parse" | "invalid-shape";

export interface HackshConfigErrorOptions extends ErrorOptions {
  file: string;
  reason: ConfigErrorReason;
  /** 1-based line, when it can be derived without quoting the file. */
  line?: number;
  /** 1-based column, when it can be derived without quoting the file. */
  column?: number;
}

/**
 * A config file could not be read or parsed.
 * The message, line, and column never include file contents or a parser snippet.
 * Reporting this error does not print usage.
 */
export class HackshConfigError extends HackshError {
  readonly file: string;
  readonly reason: ConfigErrorReason;
  readonly line?: number;
  readonly column?: number;

  constructor(message: string, options: HackshConfigErrorOptions) {
    super(message, options);
    this.file = options.file;
    this.reason = options.reason;
    if (options.line !== undefined) this.line = options.line;
    if (options.column !== undefined) this.column = options.column;
  }
}

/** Standard input could not be read. Reporting this error does not print usage. */
export class HackshStdinError extends HackshError {
  readonly reason: StdinErrorReason;
  readonly line?: number;
  readonly issues?: readonly StdinIssue[];

  constructor(message: string, options: HackshStdinErrorOptions) {
    super(message, options);
    this.reason = options.reason;
    if (options.line !== undefined) this.line = options.line;
    if (options.issues !== undefined) this.issues = options.issues;
  }
}

/** An input request that could not be completed safely. */
export class HackshPromptError extends HackshError {
  readonly reason: HackshPromptErrorReason;
  readonly prompt: PromptErrorDetails;

  constructor(message: string, options: HackshPromptErrorOptions) {
    super(message, options);
    this.reason = options.reason;
    this.prompt = options.prompt;
  }
}

export interface HackshExecErrorOptions extends ErrorOptions {
  result: ExecFailure;
}

/** An external command that did not succeed; `result` is not enumerable so error summaries omit child output. */
export class HackshExecError extends HackshError {
  readonly #result: ExecFailure;

  constructor(message: string, options: HackshExecErrorOptions) {
    super(message, options);
    this.#result = options.result;
  }

  get result(): ExecFailure {
    return this.#result;
  }
}

/** A requested process exit status; `runMain` exits with it and reports only a non-empty message. */
export class HackshExitError extends HackshError {
  readonly exitCode: number;

  constructor(exitCode: number, message?: string, options?: ErrorOptions) {
    if (!Number.isInteger(exitCode) || exitCode < 0 || exitCode > 255) {
      throw new TypeError("Exit code must be an integer from 0 to 255");
    }
    super(message, options);
    this.exitCode = exitCode;
  }
}

export type HackshErrorKind =
  | "error"
  | "config"
  | "prompt"
  | "stdin"
  | "usage"
  | "validation"
  | "thrown";

type ErrorSummaryKind =
  | { readonly kind: "stdin"; readonly issues?: readonly StdinIssueSummary[] }
  | { readonly kind: "validation"; readonly issues?: readonly ValidationIssue[] }
  | { readonly kind: Exclude<HackshErrorKind, "stdin" | "validation">; readonly issues?: never };

/**
 * Schema-free description of a thrown value.
 * hacksh puts `reason` and `route` here for `HackshUsageError`, `reason` and `prompt` here for `HackshPromptError`,
 * `reason`, `line`, and `issues` here for `HackshStdinError`, and `reason`, `file`, `line`, and `column`
 * here for `HackshConfigError`.
 * The same property names on any other error, including a `cause`, stay in `properties`.
 */
export type HackshErrorSummary = ErrorSummaryKind & {
  reason?: string;
  name: string;
  message: string;
  readonly route?: UsageErrorRoute;
  prompt?: PromptErrorDetails;
  /** Config file path. Set for `HackshConfigError`. */
  file?: string;
  /** 1-based line. Set for `HackshStdinError` or `HackshConfigError` when the failure names a line. */
  line?: number;
  /** 1-based column. Set for `HackshConfigError` when the failure names a column. */
  column?: number;
  stack?: string;
  cause?: unknown;
  properties?: Readonly<Record<string, unknown>>;
  value?: unknown;
};

function safeString(value: unknown, fallback: string): string {
  try {
    return String(value);
  } catch {
    return fallback;
  }
}

function readProperty(value: object, key: PropertyKey): unknown {
  try {
    return Reflect.get(value, key);
  } catch {
    return "[Unserializable]";
  }
}

function enumerableKeys(value: object): string[] {
  try {
    return Object.keys(value);
  } catch {
    return [];
  }
}

function hasToJSON(value: object): boolean {
  try {
    return typeof Reflect.get(value, "toJSON") === "function";
  } catch {
    return false;
  }
}

function isPlainObject(value: object): boolean {
  try {
    const prototype = Object.getPrototypeOf(value);
    return prototype === Object.prototype || prototype === null;
  } catch {
    return false;
  }
}

function summarizeIssue(issue: ValidationIssue): ValidationIssue {
  return {
    reason: issue.reason,
    arg: issue.arg,
    message: issue.message,
    ...(issue.option === undefined ? {} : { option: issue.option }),
    ...(issue.positional === undefined ? {} : { positional: issue.positional }),
    ...(issue.env === undefined ? {} : { env: issue.env }),
    ...(issue.config === undefined ? {} : { config: issue.config }),
    ...(issue.index === undefined ? {} : { index: issue.index }),
  };
}

function summarizeStdinIssues(issues: readonly StdinIssue[]): StdinIssueSummary[] {
  return issues.map(({ message, path, code }) => ({
    message,
    ...(path === undefined
      ? {}
      : { path: path.map((segment) => (typeof segment === "symbol" ? String(segment) : segment)) }),
    ...(code === undefined ? {} : { code }),
  }));
}

function summarizeErrorKind(error: Error): ErrorSummaryKind {
  if (error instanceof HackshStdinError) {
    return error.issues === undefined
      ? { kind: "stdin" }
      : { kind: "stdin", issues: summarizeStdinIssues(error.issues) };
  }
  if (error instanceof HackshValidationError) {
    return { kind: "validation", issues: error.issues.map(summarizeIssue) };
  }
  if (error instanceof HackshConfigError) return { kind: "config" };
  if (error instanceof HackshPromptError) return { kind: "prompt" };
  if (error instanceof HackshUsageError) return { kind: "usage" };
  return { kind: "error" };
}

function summarizeErrorWithSeen(error: Error, seen: WeakMap<object, unknown>): HackshErrorSummary {
  const route = error instanceof HackshUsageError ? error.route : undefined;
  const summary: HackshErrorSummary = {
    ...summarizeErrorKind(error),
    name: safeString(readProperty(error, "name"), "Error"),
    message: safeString(readProperty(error, "message"), "[Unserializable error message]"),
    ...(route === undefined
      ? {}
      : {
          route: {
            commandPath: [...route.commandPath],
            ...(route.token === undefined ? {} : { token: route.token }),
            ...(route.candidates === undefined ? {} : { candidates: [...route.candidates] }),
          },
        }),
  };
  seen.set(error, summary);

  const stack = readProperty(error, "stack");
  const cause = readProperty(error, "cause");
  if (typeof stack === "string") summary.stack = stack;
  if (cause !== undefined && !(error instanceof HackshConfigError)) {
    summary.cause = summarizeErrors(cause, seen);
  }
  if (error instanceof HackshConfigError) {
    summary.reason = error.reason;
    summary.file = error.file;
    if (error.line !== undefined) summary.line = error.line;
    if (error.column !== undefined) summary.column = error.column;
  } else if (error instanceof HackshPromptError) {
    summary.reason = error.reason;
    summary.prompt = summarizeErrors(error.prompt, seen) as PromptErrorDetails;
  } else if (error instanceof HackshStdinError) {
    summary.reason = error.reason;
    if (error.line !== undefined) summary.line = error.line;
  } else if (error instanceof HackshUsageError) {
    if (error.reason !== undefined) summary.reason = error.reason;
  }

  const reserved = new Set(["name", "message", "stack", "cause", "command", "issues"]);
  if (error instanceof HackshUsageError) {
    reserved.add("reason");
    reserved.add("route");
  }
  if (error instanceof HackshPromptError) {
    reserved.add("reason");
    reserved.add("prompt");
  }
  if (error instanceof HackshStdinError) {
    reserved.add("reason");
    reserved.add("line");
  }
  if (error instanceof HackshConfigError) {
    reserved.add("reason");
    reserved.add("file");
    reserved.add("line");
    reserved.add("column");
  }
  const properties: Record<string, unknown> = {};
  for (const key of enumerableKeys(error)) {
    if (reserved.has(key)) continue;
    properties[key] = summarizeErrors(readProperty(error, key), seen);
  }
  if (Object.keys(properties).length > 0) summary.properties = properties;
  return summary;
}

/** Recursively replace Error values with command- and schema-free summaries. */
export function summarizeErrors(
  value: unknown,
  seen: WeakMap<object, unknown> = new WeakMap(),
): unknown {
  if (typeof value !== "object" || value === null) return value;
  const existing = seen.get(value);
  if (existing !== undefined) return existing;
  if (value instanceof Error) return summarizeErrorWithSeen(value, seen);

  if (Array.isArray(value)) {
    const result: unknown[] = [];
    seen.set(value, result);
    let changed = false;
    for (const item of value) {
      const summarized = summarizeErrors(item, seen);
      result.push(summarized);
      changed ||= summarized !== item;
    }
    if (changed) return result;
    seen.set(value, value);
    return value;
  }
  if (value instanceof Map) {
    const result = new Map<unknown, unknown>();
    seen.set(value, result);
    let changed = false;
    for (const [key, item] of value) {
      const summarizedKey = summarizeErrors(key, seen);
      const summarizedItem = summarizeErrors(item, seen);
      result.set(summarizedKey, summarizedItem);
      changed ||= summarizedKey !== key || summarizedItem !== item;
    }
    if (changed) return result;
    seen.set(value, value);
    return value;
  }
  if (value instanceof Set) {
    const result = new Set<unknown>();
    seen.set(value, result);
    let changed = false;
    for (const item of value) {
      const summarized = summarizeErrors(item, seen);
      result.add(summarized);
      changed ||= summarized !== item;
    }
    if (changed) return result;
    seen.set(value, value);
    return value;
  }
  if (ArrayBuffer.isView(value) || hasToJSON(value) || !isPlainObject(value)) return value;

  const result: Record<string, unknown> = {};
  seen.set(value, result);
  let changed = false;
  for (const key of enumerableKeys(value)) {
    const original = readProperty(value, key);
    const summarized = summarizeErrors(original, seen);
    result[key] = summarized;
    changed ||= summarized !== original;
  }
  if (changed) return result;
  seen.set(value, value);
  return value;
}

/** Convert any thrown value into a canonical error description. */
export function summarizeError(error: unknown): HackshErrorSummary {
  if (error instanceof Error) return summarizeErrorWithSeen(error, new WeakMap());
  return {
    kind: "thrown",
    name: "NonErrorThrown",
    message: safeString(error, "[Unserializable thrown value]"),
    value: summarizeErrors(error),
  };
}
