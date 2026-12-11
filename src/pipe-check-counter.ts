import type { $ZodType } from "zod/v4/core";
import {
  missingUnderOptional,
  viewOf,
  type BaseView,
  type JsonPrimitive,
  type NumberView,
  type Path,
  type StringFormat,
  type StringView,
  type View,
} from "./pipe-check-view.ts";

export type JsonValue =
  | JsonPrimitive
  | readonly JsonValue[]
  | { readonly [key: string]: JsonValue };

export type UnknownReason = "opaque-schema" | "unproven";

/**
 * What a schema does with one JSON value, worked out from its definition without parsing.
 * `accept.identity` is true when parsing would also return the same value unchanged.
 */
export type Judgement =
  | { readonly kind: "accept"; readonly identity: boolean }
  | { readonly kind: "reject"; readonly path: Path; readonly message: string }
  | {
      readonly kind: "unknown";
      readonly reason: UnknownReason;
      readonly path: Path;
      readonly message: string;
    };

const ACCEPT: Judgement = { kind: "accept", identity: true };
const ACCEPT_CHANGED: Judgement = { kind: "accept", identity: false };

function reject(path: Path, message: string): Judgement {
  return { kind: "reject", path, message };
}

function unknown(reason: UnknownReason, path: Path, message: string): Judgement {
  return { kind: "unknown", reason, path, message };
}

/** Combine the judgements of separate parts of one value. Zod fails the value if any part fails. */
function all(parts: Iterable<Judgement>): Judgement {
  let undecided: Judgement | undefined;
  let identity = true;
  for (const part of parts) {
    if (part.kind === "reject") return part;
    if (part.kind === "unknown") undecided ??= part;
    else if (!part.identity) identity = false;
  }
  return undecided ?? (identity ? ACCEPT : ACCEPT_CHANGED);
}

export function preview(value: JsonValue): string {
  const text = JSON.stringify(value);
  return text.length > 60 ? `${text.slice(0, 57)}...` : text;
}

function isPlainObject(value: JsonValue): value is { readonly [key: string]: JsonValue } {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Decide a format check with plain string operations, or `undefined` when only its pattern can. */
function formatHolds(format: StringFormat, value: string): boolean | undefined {
  if (format.format === "starts_with" && format.prefix !== undefined) {
    return value.startsWith(format.prefix);
  }
  if (format.format === "ends_with" && format.suffix !== undefined) {
    return value.endsWith(format.suffix);
  }
  if (format.format === "includes" && format.includes !== undefined) {
    return value.includes(format.includes, format.position);
  }
  return undefined;
}

function codePointLength(value: string): number {
  let length = 0;
  for (
    let index = 0;
    index < value.length;
    index += (value.codePointAt(index) ?? 0) > 0xffff ? 2 : 1
  ) {
    length += 1;
  }
  return length;
}

function judgeString(view: StringView, value: JsonValue, path: Path): Judgement {
  if (typeof value !== "string") return reject(path, "expected a string");
  // Zod 4 versions differ on counting UTF-16 units or code points, so a length only decides when both agree.
  const lengths = [value.length, codePointLength(value)];
  const tooShort = lengths.map((length) => length < view.min);
  const tooLong = lengths.map((length) => length > view.max);
  if (tooShort[0] !== tooShort[1] || tooLong[0] !== tooLong[1]) {
    return unknown("unproven", path, "string length differs between UTF-16 units and code points");
  }
  if (tooShort[0]) return reject(path, `string must have at least ${view.min} characters`);
  if (tooLong[0]) return reject(path, `string must have at most ${view.max} characters`);
  return all(
    view.formats.map((format) => {
      const holds = formatHolds(format, value);
      if (holds === undefined) {
        return unknown("unproven", path, `string format \`${format.format}\` is not evaluated`);
      }
      return holds ? ACCEPT : reject(path, `string does not match format \`${format.format}\``);
    }),
  );
}

function judgeNumber(view: NumberView, value: JsonValue, path: Path): Judgement {
  if (typeof value !== "number" || !Number.isFinite(value))
    return reject(path, "expected a number");
  if (view.int && !Number.isSafeInteger(value)) return reject(path, "expected a safe integer");
  const { lo, hi } = view;
  if (lo.inclusive ? value < lo.value : value <= lo.value) {
    return reject(path, `number must be ${lo.inclusive ? ">=" : ">"} ${lo.value}`);
  }
  if (hi.inclusive ? value > hi.value : value >= hi.value) {
    return reject(path, `number must be ${hi.inclusive ? "<=" : "<"} ${hi.value}`);
  }
  return all(
    view.multipleOf.map((divisor) => {
      if (!Number.isSafeInteger(value) || !Number.isSafeInteger(divisor) || divisor === 0) {
        return unknown(
          "unproven",
          path,
          `\`multipleOf(${divisor})\` is only evaluated on integers`,
        );
      }
      return value % divisor === 0
        ? ACCEPT
        : reject(path, `number must be a multiple of ${divisor}`);
    }),
  );
}

function judgeUnion(
  view: Extract<View, { kind: "union" }>,
  value: JsonValue,
  path: Path,
): Judgement {
  const results = view.options.map((option) => judge(option, value, path));
  const accepted = results.filter((result) => result.kind === "accept");
  const undecided = results.find((result) => result.kind === "unknown");
  if (view.exclusive && !view.disjoint) {
    if (accepted.length >= 2)
      return reject(path, "more than one exclusive union option accepts the value");
    if (undecided !== undefined) return undecided;
    return accepted[0] ?? reject(path, "no union option accepts the value");
  }
  // Zod returns the first option that succeeds, so only that option's output is the union's output.
  const first = results.find((result) => result.kind !== "reject");
  if (first === undefined) return reject(path, "no union option accepts the value");
  if (first.kind === "accept") return first;
  return accepted.length > 0 ? ACCEPT_CHANGED : first;
}

function judgeObject(
  view: Extract<View, { kind: "object" }>,
  value: JsonValue,
  path: Path,
): Judgement {
  if (!isPlainObject(value)) return reject(path, "expected an object");
  const parts: Judgement[] = [];
  for (const [key, field] of view.fields) {
    parts.push(
      Object.hasOwn(value, key)
        ? judge(field, value[key]!, [...path, key])
        : judgeAbsent(field, [...path, key]),
    );
  }
  for (const key of Object.keys(value)) {
    if (view.fields.has(key)) continue;
    if (view.rest.kind === "closed") parts.push(ACCEPT_CHANGED);
    else if (view.rest.kind === "strict") parts.push(reject(path, `unexpected key \`${key}\``));
    else parts.push(judge(view.rest.schema, value[key]!, [...path, key]));
  }
  return all(parts);
}

function judgeView(view: View, value: JsonValue, path: Path): Judgement {
  switch (view.kind) {
    case "opaque":
      return unknown("opaque-schema", path, view.message);
    case "unknown":
      return ACCEPT;
    case "never":
      return reject(path, "schema accepts no value");
    case "values":
      return view.values.some((candidate) => candidate === value)
        ? ACCEPT
        : reject(
            path,
            `expected one of ${view.values.map((item) => JSON.stringify(item)).join(", ")}`,
          );
    case "optional":
    case "default":
    case "prefault":
    case "readonly":
      return judge(view.inner, value, path);
    case "nullable":
      return value === null ? ACCEPT : judge(view.inner, value, path);
    case "string":
      return judgeString(view, value, path);
    case "number":
      return judgeNumber(view, value, path);
    case "array": {
      if (!Array.isArray(value)) return reject(path, "expected an array");
      if (value.length < view.min)
        return reject(path, `array must have at least ${view.min} items`);
      if (value.length > view.max) return reject(path, `array must have at most ${view.max} items`);
      return all(value.map((item, index) => judge(view.element, item, [...path, index])));
    }
    case "tuple": {
      if (!Array.isArray(value)) return reject(path, "expected an array");
      if (value.length < view.items.length) {
        return reject(path, `tuple must have ${view.items.length} items`);
      }
      const rest = view.rest;
      if (value.length > view.items.length && rest === undefined) {
        return reject(path, `tuple must have ${view.items.length} items`);
      }
      return all(
        value.map((item, index) =>
          judge(view.items[index] ?? (rest as $ZodType), item, [...path, index]),
        ),
      );
    }
    case "object":
      return judgeObject(view, value, path);
    case "union":
      return judgeUnion(view, value, path);
  }
}

/** Custom checks may reject a value the rest of the schema accepts. */
function withUnmodeled(view: View, result: Judgement, path: Path): Judgement {
  if (view.kind === "opaque" || !view.unmodeled || result.kind !== "accept") return result;
  return unknown("opaque-schema", path, "schema has `custom` checks that are not inspected");
}

/** Judge one JSON value against `schema` as Zod would parse it. */
export function judge(schema: $ZodType, value: JsonValue, path: Path): Judgement {
  const view = viewOf(schema);
  return withUnmodeled(view, judgeView(view, value, path), path);
}

/** Judge an object field whose key is missing. */
export function judgeAbsent(schema: $ZodType, path: Path): Judgement {
  const view = viewOf(schema);
  let result: Judgement;
  switch (view.kind) {
    case "optional": {
      const missing = missingUnderOptional(view.inner);
      if (missing.kind === "filled") result = ACCEPT_CHANGED;
      else if (missing.kind === "absent") result = ACCEPT;
      else if (missing.cause !== undefined)
        result = unknown("opaque-schema", path, missing.cause.message);
      else result = unknown("unproven", path, "a missing optional key may or may not be filled in");
      break;
    }
    case "default":
      result = ACCEPT_CHANGED;
      break;
    case "prefault":
      result = unknown(
        "unproven",
        path,
        "a missing key is parsed against the `prefault` value, which is not read",
      );
      break;
    case "nullable":
    case "readonly":
      result = judgeAbsent(view.inner, path);
      break;
    case "opaque":
      result = unknown("opaque-schema", path, view.message);
      break;
    case "union":
      result = unknown("unproven", path, "a missing key is not evaluated against a union");
      break;
    default:
      result = reject(path, "required key is missing");
  }
  return withUnmodeled(view, result, path);
}

const MAX_DEPTH = 6;
const MAX_CANDIDATES = 48;
const MAX_STRING_LENGTH = 10_000;
const MAX_ARRAY_LENGTH = 16;

/** Base views reachable from the downstream schemas through wrappers and unions. */
function hintViews(hints: readonly $ZodType[]): readonly BaseView[] {
  const out: BaseView[] = [];
  const pending = [...hints];
  const seen = new Set<$ZodType>();
  while (pending.length > 0 && seen.size < 64) {
    const schema = pending.pop()!;
    if (seen.has(schema)) continue;
    seen.add(schema);
    const view = viewOf(schema);
    if (view.kind === "union") pending.push(...view.options);
    else if ("inner" in view) pending.push(view.inner);
    else out.push(view);
  }
  return out;
}

function lengthsAround(min: number, max: number, hints: readonly number[], cap: number): number[] {
  const wanted = [min, min + 1, max, max - 1];
  for (const hint of hints) wanted.push(hint - 1, hint, hint + 1);
  return [...new Set(wanted)].filter(
    (length) =>
      Number.isInteger(length) && length >= min && length <= max && length >= 0 && length <= cap,
  );
}

function stringCandidates(view: StringView, hints: readonly BaseView[]): JsonValue[] {
  const lengths: number[] = [];
  for (const hint of hints) {
    if (hint.kind === "string") lengths.push(hint.min, hint.max);
    if (hint.kind === "values") {
      for (const value of hint.values) if (typeof value === "string") lengths.push(value.length);
    }
  }
  const prefix = view.formats.map((format) => format.prefix ?? "").join("");
  const suffix = view.formats.map((format) => format.suffix ?? "").join("");
  const out: string[] = [];
  for (const length of lengthsAround(view.min, view.max, lengths, MAX_STRING_LENGTH)) {
    const fill = Math.max(0, length - prefix.length - suffix.length);
    out.push(`${prefix}${"a".repeat(fill)}${suffix}`, `${prefix}${"b".repeat(fill)}${suffix}`);
  }
  return out;
}

function numberCandidates(view: NumberView, hints: readonly BaseView[]): JsonValue[] {
  const bounds = [view.lo.value, view.hi.value];
  const divisors = [...view.multipleOf];
  for (const hint of hints) {
    if (hint.kind === "number") {
      bounds.push(hint.lo.value, hint.hi.value);
      divisors.push(...hint.multipleOf);
    }
  }
  const points = [0, 1, -1, 0.5, -0.5, 1.5, 2];
  for (const bound of bounds) points.push(bound, bound - 1, bound + 1, bound - 0.5, bound + 0.5);
  for (const divisor of divisors) {
    if (divisor === 0) continue;
    points.push(divisor, -divisor, 2 * divisor, divisor + 1, divisor / 2);
    for (const bound of bounds) {
      points.push(Math.ceil(bound / divisor) * divisor, Math.floor(bound / divisor) * divisor);
    }
  }
  return points.filter((point) => Number.isFinite(point)).map((point) => (point === 0 ? 0 : point));
}

function hintChildren(
  hints: readonly BaseView[],
  pick: (view: BaseView) => $ZodType | undefined,
): $ZodType[] {
  const out: $ZodType[] = [];
  for (const hint of hints) {
    const child = pick(hint);
    if (child !== undefined) out.push(child);
  }
  return out;
}

function itemHint(view: BaseView, index: number): $ZodType | undefined {
  if (view.kind === "array") return view.element;
  if (view.kind === "tuple") return view.items[index] ?? view.rest;
  return undefined;
}

function fieldHint(view: BaseView, key: string): $ZodType | undefined {
  if (view.kind !== "object") return undefined;
  return view.fields.get(key) ?? (view.rest.kind === "open" ? view.rest.schema : undefined);
}

/** Copy `object` with `key` set, defining the key even when it is `__proto__`. */
function withKey(
  object: { readonly [key: string]: JsonValue },
  key: string,
  value: JsonValue,
): { readonly [key: string]: JsonValue } {
  return Object.fromEntries([...Object.entries(object), [key, value]]);
}

function objectCandidates(
  view: Extract<View, { kind: "object" }>,
  hints: readonly BaseView[],
  depth: number,
): JsonValue[] {
  let base: { readonly [key: string]: JsonValue } = {};
  const variants: [string, JsonValue[]][] = [];
  for (const [key, field] of view.fields) {
    const values = generate(
      field,
      hintChildren(hints, (hint) => fieldHint(hint, key)),
      depth + 1,
    );
    const absent = judgeAbsent(field, []);
    if (!(absent.kind === "accept" && absent.identity)) {
      if (values[0] === undefined) return [];
      base = withKey(base, key, values[0]);
    }
    variants.push([key, values.slice(0, 6)]);
  }
  const out: JsonValue[] = [base];
  for (const [key, values] of variants) {
    for (const value of values) out.push(withKey(base, key, value));
  }
  if (view.rest.kind === "open") {
    const names = new Set<string>();
    for (const hint of hints) {
      if (hint.kind !== "object") continue;
      for (const key of hint.fields.keys()) if (!view.fields.has(key)) names.add(key);
    }
    let fresh = "extra";
    for (let index = 1; view.fields.has(fresh) || names.has(fresh); index += 1)
      fresh = `extra${index}`;
    names.add(fresh);
    for (const name of names) {
      const values = generate(
        view.rest.schema,
        hintChildren(hints, (hint) => fieldHint(hint, name)),
        depth + 1,
      );
      for (const value of values.slice(0, 3)) out.push(withKey(base, name, value));
    }
  }
  return out;
}

function arrayCandidates(
  view: Extract<View, { kind: "array" }>,
  hints: readonly BaseView[],
  depth: number,
): JsonValue[] {
  const lengths: number[] = [];
  for (const hint of hints) {
    if (hint.kind === "array") lengths.push(hint.min, hint.max);
    if (hint.kind === "tuple") lengths.push(hint.items.length);
  }
  const elements = generate(
    view.element,
    hintChildren(hints, (hint) => itemHint(hint, 0)),
    depth + 1,
  ).slice(0, 4);
  const out: JsonValue[] = [];
  for (const length of lengthsAround(view.min, view.max, lengths, MAX_ARRAY_LENGTH)) {
    if (length === 0) out.push([]);
    for (const element of elements) out.push(Array.from({ length }, () => element));
  }
  return out;
}

function tupleCandidates(
  view: Extract<View, { kind: "tuple" }>,
  hints: readonly BaseView[],
  depth: number,
): JsonValue[] {
  const positions = view.items.map((item, index) =>
    generate(
      item,
      hintChildren(hints, (hint) => itemHint(hint, index)),
      depth + 1,
    ).slice(0, 6),
  );
  if (positions.some((values) => values.length === 0)) return [];
  const base = positions.map((values) => values[0]!);
  const out: JsonValue[] = [base];
  positions.forEach((values, index) => {
    for (const value of values) out.push(base.map((item, at) => (at === index ? value : item)));
  });
  if (view.rest !== undefined) {
    const index = view.items.length;
    const rest = generate(
      view.rest,
      hintChildren(hints, (hint) => itemHint(hint, index)),
      depth + 1,
    );
    for (const value of rest.slice(0, 4)) out.push([...base, value]);
  }
  return out;
}

function candidatesOf(view: View, hints: readonly BaseView[], depth: number): JsonValue[] {
  switch (view.kind) {
    case "opaque":
    case "never":
      return [];
    case "unknown":
      return [null, false, 0, "", [], {}];
    case "values":
      return [...view.values];
    case "optional":
    case "default":
    case "prefault":
    case "readonly":
      return generateAt(view.inner, hints, depth);
    case "nullable":
      return [null, ...generateAt(view.inner, hints, depth)];
    case "union":
      return view.options.flatMap((option) => generateAt(option, hints, depth));
    case "string":
      return stringCandidates(view, hints);
    case "number":
      return numberCandidates(view, hints);
    case "array":
      return arrayCandidates(view, hints, depth);
    case "tuple":
      return tupleCandidates(view, hints, depth);
    case "object":
      return objectCandidates(view, hints, depth);
  }
}

function generateAt(schema: $ZodType, hints: readonly BaseView[], depth: number): JsonValue[] {
  return candidatesOf(viewOf(schema), hints, depth);
}

/**
 * JSON values `schema` may output unchanged, picked near the bounds of the `hints` schemas.
 * Values that `judge` cannot decide stay in the list so the caller can tell why a candidate is unproven.
 */
function generate(schema: $ZodType, hints: readonly $ZodType[], depth: number): JsonValue[] {
  if (depth > MAX_DEPTH) return [];
  const seen = new Set<string>();
  const out: JsonValue[] = [];
  for (const value of generateAt(schema, hintViews(hints), depth)) {
    const key = JSON.stringify(value);
    if (seen.has(key)) continue;
    seen.add(key);
    const result = judge(schema, value, []);
    if (result.kind === "reject" || (result.kind === "accept" && !result.identity)) continue;
    out.push(value);
    if (out.length >= MAX_CANDIDATES) break;
  }
  return out;
}

export type CounterResult =
  | { readonly kind: "found"; readonly path: Path; readonly message: string }
  | { readonly kind: "blocked"; readonly path: Path; readonly message: string };

/**
 * Look for a value the upstream schema outputs unchanged and the downstream schema rejects.
 * `blocked` means downstream rejects such a value, but uninspected upstream checks might never let it out.
 */
export function findCounterexample(
  upstream: $ZodType,
  downstream: $ZodType,
): CounterResult | undefined {
  let blocked: CounterResult | undefined;
  for (const value of generate(upstream, [downstream], 0)) {
    const down = judge(downstream, value, []);
    if (down.kind !== "reject") continue;
    const up = judge(upstream, value, []);
    if (up.kind === "accept") {
      return {
        kind: "found",
        path: down.path,
        message: `upstream can emit ${preview(value)}, which downstream rejects: ${down.message}`,
      };
    }
    if (up.kind === "unknown" && up.reason === "opaque-schema") {
      blocked ??= {
        kind: "blocked",
        path: up.path,
        message: `downstream rejects ${preview(value)}, but upstream may never emit it: ${up.message}`,
      };
    }
  }
  return blocked;
}
