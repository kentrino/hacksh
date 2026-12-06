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
  reason?: HackshUsageErrorReason | (string & {});
  commandPath?: readonly string[];
  token?: string;
  candidates?: readonly string[];
}

/**
 * Where a usage failure happened.
 * hacksh sets these fields. They do not include the command object.
 */
export interface UsageErrorDetails {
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

/**
 * One argument failure before it is summarized.
 * `issue` is the Zod issue, when the failure came from Zod, and is not part of the stable summary contract.
 */
export interface HackshIssue {
  /** Human-readable label. */
  arg: string;
  message: string;
  reason?: ValidationIssueReason;
  /** Kebab-case option name. Matches `options[].name` from `summarizeUsage`. */
  option?: string;
  /** Zero-based index into `arguments` from `summarizeUsage`. */
  positional?: number;
  /** Environment variable that supplied the value. */
  env?: string;
  /** Config file and key that supplied the value. */
  readonly config?: ConfigValueOrigin;
  /** 1-based index of the invalid element in a repeated option. */
  readonly index?: number;
  issue?: $ZodIssue;
}

/** An expected CLI failure that runMain reports; application errors can extend this class. */
export class HackshError extends Error {
  constructor(message?: string, options?: ErrorOptions) {
    super(message, options);
    this.name = new.target.name;
  }
}

export class HackshUsageError extends HackshError {
  readonly command: AnyCommandDef;
  readonly reason?: HackshUsageErrorReason | (string & {});
  /** Present when the caller passed `commandPath`. */
  readonly usage?: UsageErrorDetails;

  constructor(message: string, command: AnyCommandDef, options?: HackshUsageErrorOptions) {
    super(message, options);
    this.command = command;
    if (options?.reason !== undefined) this.reason = options.reason;
    if (options?.commandPath !== undefined) {
      this.usage = {
        commandPath: options.commandPath,
        ...(options.token === undefined ? {} : { token: options.token }),
        ...(options.candidates === undefined ? {} : { candidates: options.candidates }),
      };
    }
  }
}

export class HackshValidationError extends HackshUsageError {
  readonly issues: ReadonlyArray<HackshIssue>;

  constructor(
    command: AnyCommandDef,
    issues: ReadonlyArray<HackshIssue>,
    options?: Omit<HackshUsageErrorOptions, "reason">,
  ) {
    super(
      `Invalid arguments:\n${issues.map(({ arg, message }) => `  ${arg}: ${message}`).join("\n")}`,
      command,
      { ...options, reason: "invalid-arguments" },
    );
    this.issues = issues;
  }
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
export type StdinIssue = Pick<ValidationIssueSummary, "message" | "path" | "code">;

export interface HackshStdinErrorOptions extends ErrorOptions {
  /** 1-based line number for a JSON Lines failure. */
  line?: number;
  issues?: readonly StdinIssue[];
}

export type ConfigErrorReason = "read" | "parse" | "invalid-shape";

export interface HackshConfigErrorOptions {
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

  constructor(
    file: string,
    reason: ConfigErrorReason,
    message: string,
    options?: HackshConfigErrorOptions,
  ) {
    super(message);
    this.file = file;
    this.reason = reason;
    if (options?.line !== undefined) this.line = options.line;
    if (options?.column !== undefined) this.column = options.column;
  }
}

/** Standard input could not be read. Reporting this error does not print usage. */
export class HackshStdinError extends HackshError {
  readonly reason: StdinErrorReason;
  readonly line?: number;
  readonly issues?: readonly StdinIssue[];

  constructor(reason: StdinErrorReason, message: string, options?: HackshStdinErrorOptions) {
    const { line, issues, ...errorOptions } = options ?? {};
    super(message, errorOptions);
    this.reason = reason;
    if (line !== undefined) this.line = line;
    if (issues !== undefined) this.issues = issues;
  }
}

/** An input request that could not be completed safely. */
export class HackshPromptError extends HackshError {
  readonly reason: HackshPromptErrorReason;
  readonly prompt: PromptErrorDetails;

  constructor(
    reason: HackshPromptErrorReason,
    prompt: PromptErrorDetails,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.reason = reason;
    this.prompt = prompt;
  }
}

/** An external command that did not succeed; `result` is not enumerable so error summaries omit child output. */
export class HackshExecError extends HackshError {
  readonly #result: ExecFailure;

  constructor(message: string, result: ExecFailure, options?: ErrorOptions) {
    super(message, options);
    this.#result = result;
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

/**
 * One validation failure in an error summary.
 * `code`, `path`, and `details` are copied from Zod and can change with the Zod version.
 * The other fields are part of hacksh's summary contract.
 * `details` omits Zod `input` values, including values nested under `errors` or `issues`.
 */
export interface ValidationIssueSummary {
  reason: ValidationIssueReason;
  /** Human-readable label. Use the structured fields to identify the target and origin. */
  arg: string;
  message: string;
  option?: string;
  positional?: number;
  env?: string;
  /** Config file and key that supplied the value. */
  readonly config?: ConfigValueOrigin;
  /** 1-based index of the invalid element in a repeated option. */
  readonly index?: number;
  code?: string;
  path?: readonly PropertyKey[];
  details?: Readonly<Record<string, unknown>>;
}

/**
 * Schema-free description of a thrown value.
 * hacksh puts `reason` and `usage` here for `HackshUsageError`, `reason` and `prompt` here for `HackshPromptError`,
 * `reason`, `line`, and `issues` here for `HackshStdinError`, and `reason`, `file`, `line`, and `column`
 * here for `HackshConfigError`.
 * The same property names on any other error, including a `cause`, stay in `properties`.
 */
export interface HackshErrorSummary {
  kind: HackshErrorKind;
  reason?: string;
  name: string;
  message: string;
  usage?: UsageErrorDetails;
  prompt?: PromptErrorDetails;
  /** Config file path. Set for `HackshConfigError`. */
  file?: string;
  /** 1-based line. Set for `HackshStdinError` or `HackshConfigError` when the failure names a line. */
  line?: number;
  /** 1-based column. Set for `HackshConfigError` when the failure names a column. */
  column?: number;
  stack?: string;
  cause?: unknown;
  issues?: readonly ValidationIssueSummary[];
  properties?: Readonly<Record<string, unknown>>;
  value?: unknown;
}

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

function stripInputKeys(
  value: unknown,
  summarizeSeen: WeakMap<object, unknown>,
  stripSeen: WeakMap<object, unknown>,
): unknown {
  if (typeof value !== "object" || value === null) return summarizeErrors(value, summarizeSeen);
  const existing = stripSeen.get(value);
  if (existing !== undefined) return existing;
  if (Array.isArray(value)) {
    const result: unknown[] = [];
    stripSeen.set(value, result);
    for (const item of value) result.push(stripInputKeys(item, summarizeSeen, stripSeen));
    return result;
  }
  if (!isPlainObject(value)) return summarizeErrors(value, summarizeSeen);
  const result: Record<string, unknown> = {};
  stripSeen.set(value, result);
  for (const key of enumerableKeys(value)) {
    if (key === "input") continue;
    result[key] = stripInputKeys(readProperty(value, key), summarizeSeen, stripSeen);
  }
  return result;
}

function summarizeIssue(
  issue: HackshIssue,
  seen: WeakMap<object, unknown>,
): ValidationIssueSummary {
  const summary: ValidationIssueSummary = {
    reason: issue.reason ?? "invalid-value",
    arg: issue.arg,
    message: issue.message,
    ...(issue.option === undefined ? {} : { option: issue.option }),
    ...(issue.positional === undefined ? {} : { positional: issue.positional }),
    ...(issue.env === undefined ? {} : { env: issue.env }),
    ...(issue.config === undefined ? {} : { config: issue.config }),
    ...(issue.index === undefined ? {} : { index: issue.index }),
  };
  if (!issue.issue) return summary;
  const details: Record<string, unknown> = {};
  const stripSeen = new WeakMap<object, unknown>();
  for (const key of enumerableKeys(issue.issue)) {
    if (["code", "path", "message", "inst", "input"].includes(key)) continue;
    details[key] = stripInputKeys(readProperty(issue.issue, key), seen, stripSeen);
  }
  const code = readProperty(issue.issue, "code");
  const path = readProperty(issue.issue, "path");
  return {
    ...summary,
    ...(typeof code === "string" ? { code } : {}),
    ...(Array.isArray(path) ? { path } : {}),
    ...(Object.keys(details).length === 0 ? {} : { details }),
  };
}

function errorKind(error: Error): HackshErrorKind {
  if (error instanceof HackshConfigError) return "config";
  if (error instanceof HackshPromptError) return "prompt";
  if (error instanceof HackshStdinError) return "stdin";
  if (error instanceof HackshValidationError) return "validation";
  if (error instanceof HackshUsageError) return "usage";
  return "error";
}

function summarizeStdinIssues(issues: readonly StdinIssue[]): ValidationIssueSummary[] {
  return issues.map(({ message, path, code }) => {
    const hasPath = path !== undefined && path.length > 0;
    return {
      reason: "invalid-value",
      arg: hasPath ? path.map(String).join(".") : "stdin",
      message,
      ...(code === undefined ? {} : { code }),
      ...(hasPath ? { path: [...path] } : {}),
    };
  });
}

function summarizeErrorWithSeen(error: Error, seen: WeakMap<object, unknown>): HackshErrorSummary {
  const summary: HackshErrorSummary = {
    kind: errorKind(error),
    name: safeString(readProperty(error, "name"), "Error"),
    message: safeString(readProperty(error, "message"), "[Unserializable error message]"),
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
    if (error.issues !== undefined) summary.issues = summarizeStdinIssues(error.issues);
  } else if (error instanceof HackshUsageError) {
    if (error.reason !== undefined) summary.reason = error.reason;
    if (error.usage !== undefined) {
      summary.usage = {
        commandPath: [...error.usage.commandPath],
        ...(error.usage.token === undefined ? {} : { token: error.usage.token }),
        ...(error.usage.candidates === undefined
          ? {}
          : { candidates: [...error.usage.candidates] }),
      };
    }
  }
  if (error instanceof HackshValidationError) {
    summary.issues = error.issues.map((issue) => summarizeIssue(issue, seen));
  }

  const reserved = new Set(["name", "message", "stack", "cause", "command", "issues"]);
  if (error instanceof HackshUsageError) {
    reserved.add("reason");
    reserved.add("usage");
  }
  if (error instanceof HackshPromptError) {
    reserved.add("reason");
    reserved.add("prompt");
  }
  if (error instanceof HackshStdinError) {
    reserved.add("reason");
    reserved.add("line");
    reserved.add("issues");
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
