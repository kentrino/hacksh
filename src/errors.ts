import type { $ZodIssue } from "zod/v4/core";
import type { AnyCommandDef } from "./command.ts";
import type { ExecFailure, ExecFailureReason } from "./exec.ts";
import { assertExitCode } from "./exit-code.ts";
import type { NonInteractiveReason } from "./printer.ts";
import type { ConfigValueOrigin } from "./provenance.ts";

export type UsageErrorReason =
  | "unknown-command"
  | "missing-command"
  | "invalid-arguments"
  | "invalid-environment";

export interface HackshUsageErrorOptions extends ErrorOptions {
  command?: AnyCommandDef;
  reason?: UsageErrorReason | (string & {});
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
  readonly reason?: UsageErrorReason | (string & {});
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

export type PromptKind = "select" | "autocomplete" | "confirm" | "text";

export type PromptErrorReason =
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
  reason: PromptErrorReason;
  prompt: PromptErrorDetails;
  /** Why the terminal is not interactive. Set only when `reason` is "non-interactive". */
  nonInteractiveReason?: NonInteractiveReason;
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

/** Convert Zod issues to `StdinIssue`s, dropping Zod-specific fields. */
export function issuesFromZod(issues: readonly $ZodIssue[]): StdinIssue[] {
  return issues.map((issue) => ({
    message: issue.message,
    path: [...issue.path],
    ...(typeof issue.code === "string" ? { code: issue.code } : {}),
  }));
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

export type PipeErrorReason =
  | "invalid-value"
  | "not-serializable"
  | "duplicate"
  | "missing"
  | "closed"
  | "disconnected"
  | "write-error";

export interface HackshPipeErrorOptions extends ErrorOptions {
  reason: PipeErrorReason;
  /** Schema failures for an emitted value. Set when `reason` is "invalid-value". */
  issues?: readonly StdinIssue[];
}

/** A typed pipe value could not be delivered to standard output. Reporting this error does not print usage. */
export class HackshPipeError extends HackshError {
  readonly reason: PipeErrorReason;
  readonly issues?: readonly StdinIssue[];

  constructor(message: string, options: HackshPipeErrorOptions) {
    super(message, options);
    this.reason = options.reason;
    if (options.issues !== undefined) this.issues = options.issues;
  }
}

/** An input request that could not be completed safely. */
export class HackshPromptError extends HackshError {
  readonly reason: PromptErrorReason;
  readonly prompt: PromptErrorDetails;
  /** Why the terminal is not interactive. Set only when `reason` is "non-interactive". */
  readonly nonInteractiveReason?: NonInteractiveReason;

  constructor(message: string, options: HackshPromptErrorOptions) {
    super(message, options);
    this.reason = options.reason;
    this.prompt = options.prompt;
    if (options.reason === "non-interactive" && options.nonInteractiveReason !== undefined) {
      this.nonInteractiveReason = options.nonInteractiveReason;
    }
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
    assertExitCode(exitCode);
    super(message, options);
    this.exitCode = exitCode;
  }
}

export type HackshErrorKind =
  | "error"
  | "config"
  | "exec"
  | "exit"
  | "prompt"
  | "stdin"
  | "usage"
  | "validation"
  | "thrown"
  | "unexpected";

interface ErrorSummaryBase {
  name: string;
  message: string;
  stack?: string;
  cause?: unknown;
  properties?: Readonly<Record<string, unknown>>;
}

/**
 * Schema-free description of a thrown value. Narrow on `kind` to read the fields of each error class.
 * The same property names on any other error, including a `cause`, stay in `properties`.
 */
export type HackshErrorSummary =
  | (ErrorSummaryBase & { readonly kind: "error" })
  | (ErrorSummaryBase & {
      readonly kind: "usage";
      reason?: UsageErrorReason | (string & {});
      readonly route?: UsageErrorRoute;
    })
  | (ErrorSummaryBase & {
      readonly kind: "validation";
      reason: "invalid-arguments";
      readonly route?: UsageErrorRoute;
      readonly issues: readonly ValidationIssue[];
    })
  | (ErrorSummaryBase & {
      readonly kind: "config";
      reason: ConfigErrorReason;
      /** Config file path. */
      file: string;
      /** 1-based line, when the failure names a line. */
      line?: number;
      /** 1-based column, when the failure names a column. */
      column?: number;
    })
  | (ErrorSummaryBase & {
      readonly kind: "prompt";
      reason: PromptErrorReason;
      prompt: PromptErrorDetails;
      /** Present only when `reason` is "non-interactive" and the cause is known. */
      nonInteractiveReason?: NonInteractiveReason;
    })
  | (ErrorSummaryBase & {
      readonly kind: "stdin";
      reason: StdinErrorReason;
      /** 1-based line, when the failure names a line. */
      line?: number;
      readonly issues?: readonly StdinIssueSummary[];
    })
  | (ErrorSummaryBase & { readonly kind: "exec"; reason: ExecFailureReason })
  | (ErrorSummaryBase & { readonly kind: "exit"; exitCode: number })
  | (ErrorSummaryBase & { readonly kind: "thrown"; value: unknown })
  | (ErrorSummaryBase & { readonly kind: "unexpected" });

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

function summarizeRoute(route: UsageErrorRoute | undefined): { route?: UsageErrorRoute } {
  if (route === undefined) return {};
  return {
    route: {
      commandPath: [...route.commandPath],
      ...(route.token === undefined ? {} : { token: route.token }),
      ...(route.candidates === undefined ? {} : { candidates: [...route.candidates] }),
    },
  };
}

/** Build the kind-specific part of a summary and the property names it moves to the top level. */
function summarizeErrorKind(
  error: Error,
  base: ErrorSummaryBase,
): { summary: HackshErrorSummary; reserved: readonly string[] } {
  if (error instanceof HackshStdinError) {
    return {
      summary: {
        kind: "stdin",
        ...(error.issues === undefined ? {} : { issues: summarizeStdinIssues(error.issues) }),
        ...base,
        reason: error.reason,
        ...(error.line === undefined ? {} : { line: error.line }),
      },
      reserved: ["reason", "line"],
    };
  }
  if (error instanceof HackshValidationError) {
    return {
      summary: {
        kind: "validation",
        issues: error.issues.map(summarizeIssue),
        ...base,
        ...summarizeRoute(error.route),
        reason: "invalid-arguments",
      },
      reserved: ["reason", "route"],
    };
  }
  if (error instanceof HackshUsageError) {
    return {
      summary: {
        kind: "usage",
        ...base,
        ...summarizeRoute(error.route),
        ...(error.reason === undefined ? {} : { reason: error.reason }),
      },
      reserved: ["reason", "route"],
    };
  }
  if (error instanceof HackshConfigError) {
    return {
      summary: {
        kind: "config",
        ...base,
        reason: error.reason,
        file: error.file,
        ...(error.line === undefined ? {} : { line: error.line }),
        ...(error.column === undefined ? {} : { column: error.column }),
      },
      reserved: ["reason", "file", "line", "column"],
    };
  }
  if (error instanceof HackshPromptError) {
    // `prompt` is summarized after the summary is registered as seen.
    return {
      summary: {
        kind: "prompt",
        ...base,
        reason: error.reason,
        prompt: error.prompt,
        ...(error.nonInteractiveReason === undefined
          ? {}
          : { nonInteractiveReason: error.nonInteractiveReason }),
      },
      reserved: ["reason", "prompt", "nonInteractiveReason"],
    };
  }
  if (error instanceof HackshExecError) {
    return {
      summary: { kind: "exec", ...base, reason: error.result.reason },
      reserved: ["reason"],
    };
  }
  if (error instanceof HackshExitError) {
    return { summary: { kind: "exit", ...base, exitCode: error.exitCode }, reserved: ["exitCode"] };
  }
  return { summary: { kind: "error", ...base }, reserved: [] };
}

function summarizeErrorWithSeen(error: Error, seen: WeakMap<object, unknown>): HackshErrorSummary {
  const { summary, reserved: kindReserved } = summarizeErrorKind(error, {
    name: safeString(readProperty(error, "name"), "Error"),
    message: safeString(readProperty(error, "message"), "[Unserializable error message]"),
  });
  seen.set(error, summary);

  const stack = readProperty(error, "stack");
  const cause = readProperty(error, "cause");
  if (typeof stack === "string") summary.stack = stack;
  if (cause !== undefined && !(error instanceof HackshConfigError)) {
    summary.cause = summarizeErrors(cause, seen);
  }
  if (summary.kind === "prompt") {
    summary.prompt = summarizeErrors(summary.prompt, seen) as PromptErrorDetails;
  }

  const reserved = new Set([
    "name",
    "message",
    "stack",
    "cause",
    "command",
    "issues",
    ...kindReserved,
  ]);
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

/** Describe an error that is not a `HackshError` by name and message only, without stack, cause, or properties. */
export function summarizeUnexpectedError(error: unknown): HackshErrorSummary {
  if (error instanceof Error) {
    return {
      kind: "unexpected",
      name: safeString(readProperty(error, "name"), "Error"),
      message: safeString(readProperty(error, "message"), "[Unserializable error message]"),
    };
  }
  return {
    kind: "unexpected",
    name: "Error",
    message: safeString(error, "[Unserializable thrown value]"),
  };
}

/** @internal Format validation issues as the `Invalid arguments:` block shared by errors and renderers. */
export function formatValidationIssues(issues: readonly ValidationIssue[]): string {
  return `Invalid arguments:\n${issues.map(({ arg, message }) => `  ${arg}: ${message}`).join("\n")}`;
}
