import { summarizeError } from "@hacksh/errors";
import { stripVTControlCharacters } from "node:util";
import type { ExecCommand } from "./printer.ts";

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

function normalizeProperty(value: object, key: PropertyKey, ancestors: Set<object>): unknown {
  try {
    return normalizeJsonValue(Reflect.get(value, key), ancestors);
  } catch {
    return "[Unserializable]";
  }
}

const noToJson = Symbol("noToJson");

function normalizedToJson(value: object, ancestors: Set<object>): unknown {
  let toJSON: unknown;
  try {
    toJSON = Reflect.get(value, "toJSON");
  } catch {
    return noToJson;
  }
  if (typeof toJSON !== "function") return noToJson;
  try {
    const result = Reflect.apply(toJSON, value, []);
    return result === value ? noToJson : normalizeJsonValue(result, ancestors);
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

function normalizeJsonValue(value: unknown, ancestors: Set<object>): unknown {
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
  if (value instanceof Error) return normalizeJsonValue(summarizeError(value), nextAncestors);

  const jsonValue = normalizedToJson(value, nextAncestors);
  if (jsonValue !== noToJson) return jsonValue;

  if (isArrayBufferView(value)) {
    if (value instanceof DataView) {
      return Array.from(new Uint8Array(value.buffer, value.byteOffset, value.byteLength));
    }
    try {
      return Array.from(value as unknown as Iterable<unknown>, (item) =>
        normalizeJsonValue(item, nextAncestors),
      );
    } catch {
      return "[Unserializable]";
    }
  }
  if (value instanceof ArrayBuffer) return Array.from(new Uint8Array(value));
  if (Array.isArray(value)) {
    return Array.from({ length: value.length }, (_, index) =>
      normalizeProperty(value, index, nextAncestors),
    );
  }
  if (value instanceof Map) {
    try {
      return [...value].map(([key, item]) => [
        normalizeJsonValue(key, nextAncestors),
        normalizeJsonValue(item, nextAncestors),
      ]);
    } catch {
      return "[Unserializable]";
    }
  }
  if (value instanceof Set) {
    try {
      return [...value].map((item) => normalizeJsonValue(item, nextAncestors));
    } catch {
      return "[Unserializable]";
    }
  }

  const keys = normalizedKeys(value);
  if (!keys) return safeString(value);
  const result: Record<string, unknown> = {};
  for (const key of keys) {
    result[stripVTControlCharacters(key)] = normalizeProperty(value, key, nextAncestors);
  }
  return result;
}

/** Normalize arbitrary event data into values accepted by JSON.stringify. */
export function normalizeJson(value: unknown): unknown {
  return normalizeJsonValue(value, new Set<object>());
}
