import { stripVTControlCharacters } from "node:util";
import type { ExecCommand } from "./printer.ts";

export interface NormalizeJsonOptions {
  /** Custom Error summarizer (e.g. for class-specific fields). Defaults to a plain Error summary. */
  readonly summarizeError?: (error: Error) => unknown;
}

function formatArgument(value: string): string {
  return value === "" || /[\s"'\\$`;|&<>*?()[\]{}~#!]/.test(value) ? JSON.stringify(value) : value;
}

export function formatExecCommand(command: Pick<ExecCommand, "file" | "args">): string {
  return [command.file, ...command.args].map(formatArgument).join(" ");
}

function safeString(value: unknown, fallback = "[Unserializable]"): string {
  try {
    return String(value);
  } catch {
    return fallback;
  }
}

function normalizedKeys(value: object): string[] | undefined {
  try {
    return Object.keys(value);
  } catch {
    return undefined;
  }
}

function defaultSummarizeError(error: Error): Record<string, unknown> {
  let name = "Error";
  try {
    name = safeString(Reflect.get(error, "name"), "Error");
  } catch {
    name = "Error";
  }
  let message = "[Unserializable error message]";
  try {
    message = safeString(Reflect.get(error, "message"), "[Unserializable error message]");
  } catch {
    message = "[Unserializable error message]";
  }
  const summary: Record<string, unknown> = { kind: "error", name, message };
  try {
    const stack = Reflect.get(error, "stack");
    if (typeof stack === "string") summary.stack = stack;
  } catch {
    // Ignore unreadable stack getters.
  }
  try {
    const cause = Reflect.get(error, "cause");
    if (cause !== undefined) summary.cause = cause;
  } catch {
    // Ignore unreadable cause getters.
  }
  const reserved = new Set(["name", "message", "stack", "cause"]);
  const keys = normalizedKeys(error);
  if (keys) {
    const properties: Record<string, unknown> = {};
    for (const key of keys) {
      if (reserved.has(key)) continue;
      try {
        properties[key] = Reflect.get(error, key);
      } catch {
        properties[key] = "[Unserializable]";
      }
    }
    if (Object.keys(properties).length > 0) summary.properties = properties;
  }
  return summary;
}

type ErrorSummarizer = (error: Error) => unknown;

function normalizeProperty(
  value: object,
  key: PropertyKey,
  ancestors: Set<object>,
  summarize: ErrorSummarizer,
): unknown {
  try {
    return normalizeJsonValue(Reflect.get(value, key), ancestors, summarize);
  } catch {
    return "[Unserializable]";
  }
}

const noToJson = Symbol("noToJson");

function normalizedToJson(
  value: object,
  ancestors: Set<object>,
  summarize: ErrorSummarizer,
): unknown {
  let toJSON: unknown;
  try {
    toJSON = Reflect.get(value, "toJSON");
  } catch {
    return noToJson;
  }
  if (typeof toJSON !== "function") return noToJson;
  try {
    const result = Reflect.apply(toJSON, value, []);
    return result === value ? noToJson : normalizeJsonValue(result, ancestors, summarize);
  } catch {
    return noToJson;
  }
}

function isArrayBufferView(value: object): value is ArrayBufferView {
  try {
    return ArrayBuffer.isView(value);
  } catch {
    return false;
  }
}

function normalizeJsonValue(
  value: unknown,
  ancestors: Set<object>,
  summarize: ErrorSummarizer,
): unknown {
  switch (typeof value) {
    case "string":
      return stripVTControlCharacters(value);
    case "boolean":
      return value;
    case "number":
      return Number.isFinite(value) ? value : null;
    case "bigint":
      return value.toString();
    case "undefined":
      return "[undefined]";
    case "symbol":
      return `[symbol:${stripVTControlCharacters(value.description ?? "")}]`;
    case "function":
      return `[function:${stripVTControlCharacters(value.name || "anonymous")}]`;
    case "object":
      break;
  }
  if (value === null) return null;
  if (ancestors.has(value)) return "[Circular]";

  const nextAncestors = new Set(ancestors).add(value);
  if (value instanceof Error) return normalizeJsonValue(summarize(value), nextAncestors, summarize);

  const jsonValue = normalizedToJson(value, nextAncestors, summarize);
  if (jsonValue !== noToJson) return jsonValue;

  if (isArrayBufferView(value)) {
    if (value instanceof DataView) {
      return Array.from(new Uint8Array(value.buffer, value.byteOffset, value.byteLength));
    }
    try {
      return Array.from(value as unknown as Iterable<unknown>, (item) =>
        normalizeJsonValue(item, nextAncestors, summarize),
      );
    } catch {
      return "[Unserializable]";
    }
  }
  if (value instanceof ArrayBuffer) return Array.from(new Uint8Array(value));
  if (Array.isArray(value)) {
    return Array.from({ length: value.length }, (_, index) =>
      normalizeProperty(value, index, nextAncestors, summarize),
    );
  }
  if (value instanceof Map) {
    try {
      return [...value].map(([key, item]) => [
        normalizeJsonValue(key, nextAncestors, summarize),
        normalizeJsonValue(item, nextAncestors, summarize),
      ]);
    } catch {
      return "[Unserializable]";
    }
  }
  if (value instanceof Set) {
    try {
      return [...value].map((item) => normalizeJsonValue(item, nextAncestors, summarize));
    } catch {
      return "[Unserializable]";
    }
  }

  const keys = normalizedKeys(value);
  if (!keys) return safeString(value);
  const result: Record<string, unknown> = {};
  for (const key of keys) {
    result[stripVTControlCharacters(key)] = normalizeProperty(value, key, nextAncestors, summarize);
  }
  return result;
}

/** Normalize arbitrary event data into values accepted by JSON.stringify. */
export function normalizeJson(value: unknown, options?: NormalizeJsonOptions): unknown {
  return normalizeJsonValue(
    value,
    new Set<object>(),
    options?.summarizeError ?? defaultSummarizeError,
  );
}
