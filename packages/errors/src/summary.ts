import type {
  ConfigErrorReason,
  ErrorDetailOf,
  ExecFailureReason,
  HackshErrorDetail,
  HackshErrorKind,
  NonInteractiveReason,
  PipeErrorReason,
  PromptErrorDetails,
  PromptErrorReason,
  StdinErrorReason,
  StdinIssue,
  StdinIssueSummary,
  UsageErrorReason,
  UsageErrorRoute,
  ValidationIssue,
  ValidationIssueSummary,
} from "./detail.ts";
import { HackshError } from "./hacksh-error.ts";

interface ErrorSummaryBase {
  name: string;
  message: string;
  stack?: string;
  cause?: unknown;
  properties?: Readonly<Record<string, unknown>>;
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

function summarizeValidationIssue(issue: ValidationIssue): ValidationIssueSummary {
  return {
    reason: issue.reason,
    arg: issue.arg,
    message: issue.message,
    ...(issue.option === undefined ? {} : { option: issue.option }),
    ...(issue.positional === undefined ? {} : { positional: issue.positional }),
    ...(issue.env === undefined ? {} : { env: issue.env }),
    ...(issue.config === undefined
      ? {}
      : {
          config: {
            scope: issue.config.scope,
            file: issue.config.file,
            keyPath: [...issue.config.keyPath],
          },
        }),
    ...(issue.index === undefined ? {} : { index: issue.index }),
    ...(issue.suggestions === undefined || issue.suggestions.length === 0
      ? {}
      : { suggestions: [...issue.suggestions] }),
  };
}

function summarizeStdinIssues(issues: readonly StdinIssue[]): readonly StdinIssueSummary[] {
  return issues.map(({ message, path, code }) => ({
    message,
    ...(path === undefined
      ? {}
      : {
          path: path.map((segment) => (typeof segment === "symbol" ? String(segment) : segment)),
        }),
    ...(code === undefined ? {} : { code }),
  }));
}

function summarizeRoute(route: UsageErrorRoute | undefined): { readonly route?: UsageErrorRoute } {
  if (route === undefined) return {};
  return {
    route: {
      commandPath: [...route.commandPath],
      ...(route.token === undefined ? {} : { token: route.token }),
      ...(route.candidates === undefined ? {} : { candidates: [...route.candidates] }),
      ...(route.suggestions === undefined || route.suggestions.length === 0
        ? {}
        : { suggestions: [...route.suggestions] }),
    },
  };
}

const detailSummarizers = {
  error: (
    _detail: ErrorDetailOf<"error">,
    base: ErrorSummaryBase,
  ): ErrorSummaryBase & { readonly kind: "error" } => ({
    kind: "error",
    ...base,
  }),
  usage: (
    detail: ErrorDetailOf<"usage">,
    base: ErrorSummaryBase,
  ): ErrorSummaryBase & {
    readonly kind: "usage";
    reason?: UsageErrorReason | (string & {});
    readonly route?: UsageErrorRoute;
  } => ({
    kind: "usage",
    ...base,
    ...summarizeRoute(detail.route),
    ...(detail.reason === undefined ? {} : { reason: detail.reason }),
  }),
  validation: (
    detail: ErrorDetailOf<"validation">,
    base: ErrorSummaryBase,
  ): ErrorSummaryBase & {
    readonly kind: "validation";
    reason: "invalid-arguments";
    readonly route?: UsageErrorRoute;
    readonly issues: readonly ValidationIssueSummary[];
  } => ({
    kind: "validation",
    ...base,
    reason: "invalid-arguments",
    ...summarizeRoute(detail.route),
    issues: detail.issues.map(summarizeValidationIssue),
  }),
  config: (
    detail: ErrorDetailOf<"config">,
    base: ErrorSummaryBase,
  ): ErrorSummaryBase & {
    readonly kind: "config";
    reason: ConfigErrorReason;
    file: string;
    line?: number;
    column?: number;
  } => ({
    kind: "config",
    ...base,
    reason: detail.reason,
    file: detail.file,
    ...(detail.line === undefined ? {} : { line: detail.line }),
    ...(detail.column === undefined ? {} : { column: detail.column }),
  }),
  exec: (
    detail: ErrorDetailOf<"exec">,
    base: ErrorSummaryBase,
  ): ErrorSummaryBase & { readonly kind: "exec"; reason: ExecFailureReason } => ({
    kind: "exec",
    ...base,
    reason: detail.result.reason,
  }),
  exit: (
    detail: ErrorDetailOf<"exit">,
    base: ErrorSummaryBase,
  ): ErrorSummaryBase & { readonly kind: "exit"; exitCode: number } => ({
    kind: "exit",
    ...base,
    exitCode: detail.exitCode,
  }),
  pipe: (
    detail: ErrorDetailOf<"pipe">,
    base: ErrorSummaryBase,
  ): ErrorSummaryBase & {
    readonly kind: "pipe";
    reason: PipeErrorReason;
    readonly issues?: readonly StdinIssueSummary[];
  } => ({
    kind: "pipe",
    ...base,
    reason: detail.reason,
    ...(detail.issues === undefined ? {} : { issues: summarizeStdinIssues(detail.issues) }),
  }),
  prompt: (
    detail: ErrorDetailOf<"prompt">,
    base: ErrorSummaryBase,
  ): ErrorSummaryBase & {
    readonly kind: "prompt";
    reason: PromptErrorReason;
    prompt: PromptErrorDetails;
    nonInteractiveReason?: NonInteractiveReason;
  } => ({
    kind: "prompt",
    ...base,
    reason: detail.reason,
    prompt: detail.prompt,
    ...(detail.nonInteractiveReason === undefined
      ? {}
      : { nonInteractiveReason: detail.nonInteractiveReason }),
  }),
  stdin: (
    detail: ErrorDetailOf<"stdin">,
    base: ErrorSummaryBase,
  ): ErrorSummaryBase & {
    readonly kind: "stdin";
    reason: StdinErrorReason;
    line?: number;
    readonly issues?: readonly StdinIssueSummary[];
  } => ({
    kind: "stdin",
    ...base,
    reason: detail.reason,
    ...(detail.line === undefined ? {} : { line: detail.line }),
    ...(detail.issues === undefined ? {} : { issues: summarizeStdinIssues(detail.issues) }),
  }),
} satisfies {
  [K in HackshErrorKind]: (
    detail: ErrorDetailOf<K>,
    base: ErrorSummaryBase,
  ) => ErrorSummaryBase & { readonly kind: K };
};

type DetailErrorSummary = {
  [K in HackshErrorKind]: ReturnType<(typeof detailSummarizers)[K]>;
}[HackshErrorKind];

/**
 * Schema-free description of a thrown value. Narrow on `kind` to read the fields of each error kind.
 */
export type HackshErrorSummary =
  | DetailErrorSummary
  | (ErrorSummaryBase & { readonly kind: "thrown"; value: unknown })
  | (ErrorSummaryBase & { readonly kind: "unexpected" });

export type HackshErrorSummaryKind = HackshErrorSummary["kind"];

function summarizeDetail<K extends HackshErrorKind>(
  detail: ErrorDetailOf<K>,
  base: ErrorSummaryBase,
): DetailErrorSummary {
  return detailSummarizers[detail.kind](detail as never, base);
}

function readHackshDetail(error: HackshError): HackshErrorDetail {
  return Reflect.get(HackshError.prototype, "detail", error) as HackshErrorDetail;
}

const BASE_RESERVED_KEYS: ReadonlySet<string> = new Set(["name", "message", "stack", "cause"]);
const HACKSH_RESERVED_KEYS: ReadonlySet<string> = new Set([
  "name",
  "message",
  "stack",
  "cause",
  "detail",
]);

function summarizeErrorWithSeen(error: Error, seen: WeakMap<object, unknown>): HackshErrorSummary {
  const base: ErrorSummaryBase = {
    name: safeString(readProperty(error, "name"), "Error"),
    message: safeString(readProperty(error, "message"), "[Unserializable error message]"),
  };

  const isHackshError = error instanceof HackshError;
  const detail = isHackshError ? readHackshDetail(error) : undefined;
  const summary: HackshErrorSummary =
    detail !== undefined ? summarizeDetail(detail, base) : { kind: "error", ...base };
  seen.set(error, summary);

  const stack = readProperty(error, "stack");
  const cause = readProperty(error, "cause");
  if (typeof stack === "string") summary.stack = stack;
  if (cause !== undefined && detail?.kind !== "config") {
    summary.cause = summarizeErrors(cause, seen);
  }
  if (summary.kind === "prompt") {
    summary.prompt = summarizeErrors(summary.prompt, seen) as PromptErrorDetails;
  }

  const reserved = isHackshError ? HACKSH_RESERVED_KEYS : BASE_RESERVED_KEYS;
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
