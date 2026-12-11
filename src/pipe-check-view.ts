import { $ZodCheckMinLength, type $ZodType } from "zod/v4/core";
import { checkKind, definition, METADATA_CHECKS, type ZodDef } from "./schema.ts";

/**
 * One level of a Zod schema, read for `checkPipe` without running getters, parsers, or checks.
 * Child schemas stay as references so recursive schemas are walked lazily.
 * Anything this module does not model becomes `opaque`.
 */

export type Path = readonly (string | number)[];
export type JsonPrimitive = string | number | boolean | null;

/** A schema, or part of one, that `checkPipe` does not inspect. */
export class Opaque {
  readonly kind = "opaque";
  readonly message: string;

  constructor(message: string) {
    this.message = message;
  }
}

export interface Bound {
  readonly value: number;
  readonly inclusive: boolean;
}

/** A string format check, keyed by every parameter that affects what it accepts. */
export interface StringFormat {
  readonly key: string;
  readonly format: string;
  readonly prefix?: string;
  readonly suffix?: string;
  readonly includes?: string;
  readonly position?: number;
}

interface Checked {
  /** The schema has `custom` checks or conditional built-in checks; they only reject more values. */
  readonly unmodeled: boolean;
}

export interface StringView extends Checked {
  readonly kind: "string";
  readonly min: number;
  readonly max: number;
  readonly formats: readonly StringFormat[];
}

export interface NumberView extends Checked {
  readonly kind: "number";
  readonly int: boolean;
  readonly lo: Bound;
  readonly hi: Bound;
  readonly multipleOf: readonly number[];
  readonly formats: readonly string[];
}

/** A finite set of JSON primitives: `literal`, `enum`, `boolean`, and `null`. */
export interface ValuesView extends Checked {
  readonly kind: "values";
  readonly values: readonly JsonPrimitive[];
}

export interface ArrayView extends Checked {
  readonly kind: "array";
  readonly element: $ZodType;
  readonly min: number;
  readonly max: number;
}

export interface TupleView extends Checked {
  readonly kind: "tuple";
  readonly items: readonly $ZodType[];
  readonly rest: $ZodType | undefined;
}

/**
 * `closed` drops undeclared keys on output and ignores them on input (`strip`).
 * `strict` rejects them on input. `open` passes them through when they match `schema`.
 */
export type ObjectRest =
  | { readonly kind: "closed" }
  | { readonly kind: "strict" }
  | { readonly kind: "open"; readonly schema: $ZodType };

export interface ObjectView extends Checked {
  readonly kind: "object";
  readonly fields: ReadonlyMap<string, $ZodType>;
  readonly rest: ObjectRest;
}

export interface UnionView extends Checked {
  readonly kind: "union";
  readonly options: readonly $ZodType[];
  /** `z.xor` and discriminated unions accept a value only when exactly one option does. */
  readonly exclusive: boolean;
  /** Whether at most one option can accept any value, so the union behaves like a plain one. */
  readonly disjoint: boolean;
}

export interface WrapperView extends Checked {
  readonly kind: "optional" | "nullable" | "default" | "prefault" | "readonly";
  readonly inner: $ZodType;
}

export interface UnknownView extends Checked {
  readonly kind: "unknown";
}

export interface NeverView extends Checked {
  readonly kind: "never";
}

export type View =
  | Opaque
  | StringView
  | NumberView
  | ValuesView
  | ArrayView
  | TupleView
  | ObjectView
  | UnionView
  | WrapperView
  | UnknownView
  | NeverView;

export type BaseView = Exclude<View, WrapperView | UnionView>;

export function opaque(message: string): Opaque {
  return new Opaque(message);
}

export function isZodSchema(value: unknown): value is $ZodType {
  if (typeof value !== "object" || value === null) return false;
  const internals = dataProperty(value, "_zod");
  return typeof internals === "object" && internals !== null && "def" in internals;
}

const ACCESSOR: unique symbol = Symbol("accessor");

/** An own data property, `undefined` when missing, or `ACCESSOR` without calling the getter. */
function dataProperty(target: object, key: string): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(target, key);
  if (descriptor === undefined) return undefined;
  return "value" in descriptor ? descriptor.value : ACCESSOR;
}

function childSchema(def: ZodDef, key: string): $ZodType | Opaque {
  const value = dataProperty(def, key);
  if (value === ACCESSOR) return opaque(`\`${def.type}\` schema reads \`${key}\` through a getter`);
  if (!isZodSchema(value)) return opaque(`\`${def.type}\` schema has no \`${key}\` schema`);
  return value;
}

const NUMBER_FORMAT_RANGES: Readonly<Record<string, readonly [number, number]>> = {
  safeint: [Number.MIN_SAFE_INTEGER, Number.MAX_SAFE_INTEGER],
  int32: [-2147483648, 2147483647],
  uint32: [0, 4294967295],
  float32: [-3.4028234663852886e38, 3.4028234663852886e38],
  float64: [-Number.MAX_VALUE, Number.MAX_VALUE],
};

/** Formats whose check only tests the value. `url` rewrites the value, so it is left out. */
const STRING_FORMATS = new Set([
  "email",
  "emoji",
  "uuid",
  "guid",
  "nanoid",
  "cuid",
  "cuid2",
  "ulid",
  "xid",
  "ksuid",
  "datetime",
  "date",
  "time",
  "duration",
  "ipv4",
  "ipv6",
  "cidrv4",
  "cidrv6",
  "base64",
  "base64url",
  "json_string",
  "e164",
  "credit_card",
  "iban",
  "lowercase",
  "uppercase",
  "regex",
  "jwt",
  "starts_with",
  "ends_with",
  "includes",
]);

/** Definition keys that do not change which values a check accepts. */
const INERT_CHECK_KEYS = new Set(["type", "check", "checks", "error", "abort", "when", "coerce"]);
const STRING_FORMAT_KEYS = new Set([
  "format",
  "pattern",
  "prefix",
  "suffix",
  "includes",
  "position",
]);

/** The `when` that length checks get when the caller passes none. It runs on every string and array. */
const DEFAULT_LENGTH_WHEN = new $ZodCheckMinLength({ check: "min_length", minimum: 0 })._zod.def
  .when;
const LENGTH_CHECKS = new Set(["min_length", "max_length", "length_equals"]);

type CheckDef = Record<string, unknown> & { check: string };

interface CheckList {
  readonly constraints: readonly CheckDef[];
  readonly unmodeled: boolean;
}

/**
 * Sort the checks on `def` into known constraints and checks that only reject more values.
 * A check that may change the value, or that this module does not know, makes the schema opaque.
 * `z.email()` and `z.int()` store their check on the definition itself, so it counts as the first check.
 */
function readChecks(def: ZodDef, known: ReadonlySet<string>): CheckList | Opaque {
  const defs: unknown[] = [];
  if (typeof def.check === "string") defs.push(def);
  const checks = dataProperty(def, "checks");
  if (checks === ACCESSOR)
    return opaque(`\`${def.type}\` schema reads its checks through a getter`);
  if (Array.isArray(checks)) {
    for (const check of checks) {
      const kind = checkKind(check);
      if (kind === undefined) return opaque(`\`${def.type}\` schema has an unreadable check`);
      if (METADATA_CHECKS.has(kind)) continue;
      defs.push((check as { _zod: { def: unknown } })._zod.def);
    }
  } else if (checks !== undefined) {
    return opaque(`\`${def.type}\` schema has unreadable checks`);
  }

  const constraints: CheckDef[] = [];
  let unmodeled = false;
  for (const raw of defs) {
    const check = raw as CheckDef;
    if (check.check === "custom") {
      unmodeled = true;
      continue;
    }
    if (check.check === "overwrite") {
      return opaque(`\`${def.type}\` schema rewrites the value with an \`overwrite\` check`);
    }
    if (!known.has(check.check)) {
      return opaque(`\`${def.type}\` schema has an unsupported \`${check.check}\` check`);
    }
    const defaultWhen = LENGTH_CHECKS.has(check.check) ? DEFAULT_LENGTH_WHEN : undefined;
    if (check.when !== undefined && check.when !== defaultWhen) {
      unmodeled = true;
      continue;
    }
    constraints.push(check);
  }
  return { constraints, unmodeled };
}

function finiteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function lengthBounds(def: ZodDef, list: CheckList): { min: number; max: number } | Opaque {
  let min = 0;
  let max = Number.POSITIVE_INFINITY;
  for (const check of list.constraints) {
    const amount =
      check.check === "min_length"
        ? check.minimum
        : check.check === "max_length"
          ? check.maximum
          : check.length;
    if (!finiteNumber(amount)) {
      return opaque(`\`${def.type}\` schema has a malformed \`${check.check}\` check`);
    }
    if (check.check !== "max_length") min = Math.max(min, amount);
    if (check.check !== "min_length") max = Math.min(max, amount);
  }
  return { min, max };
}

function stringFormat(check: CheckDef): StringFormat | Opaque {
  const format = check.format;
  if (typeof format !== "string" || !STRING_FORMATS.has(format)) {
    return opaque(`string format \`${String(format)}\` is not supported`);
  }
  const parts: string[] = [];
  for (const key of Object.keys(check).sort()) {
    if (INERT_CHECK_KEYS.has(key)) continue;
    const value = dataProperty(check, key);
    if (value === undefined) continue;
    if (!STRING_FORMAT_KEYS.has(key)) {
      return opaque(`string format \`${format}\` has an unsupported \`${key}\` option`);
    }
    if (value instanceof RegExp) {
      parts.push(`${key}=/${value.source}/${value.flags}`);
    } else if (typeof value === "string" || finiteNumber(value)) {
      parts.push(`${key}=${JSON.stringify(value)}`);
    } else {
      return opaque(`string format \`${format}\` has an unreadable \`${key}\` option`);
    }
  }
  const text = (key: string): string | undefined => {
    const value = check[key];
    return typeof value === "string" ? value : undefined;
  };
  const position = check.position;
  return {
    key: parts.join(";"),
    format,
    ...(text("prefix") === undefined ? {} : { prefix: text("prefix") }),
    ...(text("suffix") === undefined ? {} : { suffix: text("suffix") }),
    ...(text("includes") === undefined ? {} : { includes: text("includes") }),
    ...(finiteNumber(position) ? { position } : {}),
  };
}

const STRING_CHECKS = new Set(["min_length", "max_length", "length_equals", "string_format"]);

function stringView(def: ZodDef): StringView | Opaque {
  const list = readChecks(def, STRING_CHECKS);
  if (list instanceof Opaque) return list;
  const lengths = lengthBounds(def, {
    constraints: list.constraints.filter((check) => check.check !== "string_format"),
    unmodeled: list.unmodeled,
  });
  if (lengths instanceof Opaque) return lengths;
  const formats: StringFormat[] = [];
  for (const check of list.constraints) {
    if (check.check !== "string_format") continue;
    const format = stringFormat(check);
    if (format instanceof Opaque) return format;
    formats.push(format);
  }
  return { kind: "string", unmodeled: list.unmodeled, ...lengths, formats };
}

function tighterLower(a: Bound, b: Bound): Bound {
  if (a.value !== b.value) return a.value > b.value ? a : b;
  return a.inclusive ? b : a;
}

function tighterUpper(a: Bound, b: Bound): Bound {
  if (a.value !== b.value) return a.value < b.value ? a : b;
  return a.inclusive ? b : a;
}

const NUMBER_CHECKS = new Set(["greater_than", "less_than", "multiple_of", "number_format"]);

/**
 * Normalize `z.int()`, `.int()`, `int32()`, `gt` / `gte` / `lt` / `lte`, and `multipleOf` into one shape.
 * Integer bounds are rounded to inclusive integers so `int().gt(0)` and `int().gte(1)` compare equal.
 */
function numberView(def: ZodDef): NumberView | Opaque {
  const list = readChecks(def, NUMBER_CHECKS);
  if (list instanceof Opaque) return list;
  let int = false;
  let lo: Bound = { value: -Number.MAX_VALUE, inclusive: true };
  let hi: Bound = { value: Number.MAX_VALUE, inclusive: true };
  const multipleOf: number[] = [];
  const formats: string[] = [];
  for (const check of list.constraints) {
    if (check.check === "number_format") {
      const format = check.format;
      const range = typeof format === "string" ? NUMBER_FORMAT_RANGES[format] : undefined;
      if (typeof format !== "string" || range === undefined) {
        return opaque(`number format \`${String(format)}\` is not supported`);
      }
      formats.push(format);
      if (format.includes("int")) int = true;
      lo = tighterLower(lo, { value: range[0], inclusive: true });
      hi = tighterUpper(hi, { value: range[1], inclusive: true });
      continue;
    }
    if (!finiteNumber(check.value)) {
      return opaque(`number schema has a non-number \`${check.check}\` bound`);
    }
    if (check.check === "multiple_of") {
      multipleOf.push(check.value);
      continue;
    }
    const bound = { value: check.value, inclusive: check.inclusive === true };
    if (check.check === "greater_than") lo = tighterLower(lo, bound);
    else hi = tighterUpper(hi, bound);
  }
  if (int) {
    lo = { value: lo.inclusive ? Math.ceil(lo.value) : Math.floor(lo.value) + 1, inclusive: true };
    hi = { value: hi.inclusive ? Math.floor(hi.value) : Math.ceil(hi.value) - 1, inclusive: true };
  }
  return { kind: "number", unmodeled: list.unmodeled, int, lo, hi, multipleOf, formats };
}

function jsonPrimitive(value: unknown): value is JsonPrimitive {
  if (value === null || typeof value === "string" || typeof value === "boolean") return true;
  return finiteNumber(value) && !Object.is(value, -0);
}

function valuesView(def: ZodDef, values: readonly unknown[]): ValuesView | Opaque {
  if (!values.every(jsonPrimitive)) return opaque(`\`${def.type}\` schema has a non-JSON value`);
  const list = readChecks(def, new Set());
  if (list instanceof Opaque) return list;
  return { kind: "values", unmodeled: list.unmodeled, values };
}

/** `z.enum` values, dropping the reverse-mapping keys of numeric TypeScript enums like Zod does. */
function enumValues(def: ZodDef): readonly unknown[] | Opaque {
  const entries = dataProperty(def, "entries");
  if (typeof entries !== "object" || entries === null) {
    return opaque("enum schema has unreadable entries");
  }
  const pairs: [string, unknown][] = [];
  for (const key of Object.keys(entries)) {
    const value = dataProperty(entries, key);
    if (value === ACCESSOR) return opaque("enum schema has a getter entry");
    pairs.push([key, value]);
  }
  const numeric = pairs.map(([, value]) => value).filter((value) => typeof value === "number");
  return pairs.filter(([key]) => !numeric.includes(Number(key))).map(([, value]) => value);
}

function schemaList(def: ZodDef, key: string): readonly $ZodType[] | Opaque {
  const value = dataProperty(def, key);
  if (!Array.isArray(value)) return opaque(`\`${def.type}\` schema has unreadable \`${key}\``);
  const list: $ZodType[] = [];
  for (let index = 0; index < value.length; index += 1) {
    const item = dataProperty(value, String(index));
    if (!isZodSchema(item)) return opaque(`\`${def.type}\` schema has unreadable \`${key}\``);
    list.push(item);
  }
  return list;
}

/**
 * Read `def.shape` in either form without running getters.
 * Before the first parse it is an accessor whose function keeps the source shape on `raw`;
 * afterwards it is a data property. A field that is still a getter makes the object opaque.
 */
function readShape(def: ZodDef): ReadonlyMap<string, $ZodType> | Opaque {
  const descriptor = Object.getOwnPropertyDescriptor(def, "shape");
  if (descriptor === undefined) return opaque("object schema has no shape");
  let source: unknown;
  if ("value" in descriptor) {
    source = descriptor.value;
  } else {
    const getter = dataProperty(descriptor, "get");
    source = typeof getter === "function" ? dataProperty(getter, "raw") : undefined;
    if (typeof source !== "object" || source === null) {
      return opaque("object shape is behind a getter without a readable source shape");
    }
  }
  if (typeof source !== "object" || source === null) return opaque("object schema has no shape");
  const fields = new Map<string, $ZodType>();
  for (const key of Object.keys(source)) {
    const field = dataProperty(source, key);
    if (field === ACCESSOR) return opaque(`object field \`${key}\` is a getter that has not run`);
    if (!isZodSchema(field)) return opaque(`object field \`${key}\` is not a Zod schema`);
    fields.set(key, field);
  }
  return fields;
}

function objectView(def: ZodDef): ObjectView | Opaque {
  const fields = readShape(def);
  if (fields instanceof Opaque) return fields;
  const list = readChecks(def, new Set());
  if (list instanceof Opaque) return list;
  const catchall = dataProperty(def, "catchall");
  let rest: ObjectRest;
  if (catchall === undefined) {
    rest = { kind: "closed" };
  } else if (!isZodSchema(catchall)) {
    return opaque("object schema has an unreadable catchall");
  } else if (definition(catchall).type === "never") {
    rest = { kind: "strict" };
  } else {
    rest = { kind: "open", schema: catchall };
  }
  return { kind: "object", unmodeled: list.unmodeled, fields, rest };
}

/** Required discriminator values of a union option, or `undefined` when they cannot be read. */
function discriminatorValues(option: $ZodType, key: string): readonly JsonPrimitive[] | undefined {
  const view = viewOf(option);
  if (view.kind !== "object") return undefined;
  const field = view.fields.get(key);
  if (field === undefined) return undefined;
  const fieldView = viewOf(field);
  return fieldView.kind === "values" ? fieldView.values : undefined;
}

function disjointDiscriminators(def: ZodDef, options: readonly $ZodType[]): boolean {
  const key = def.discriminator;
  if (typeof key !== "string") return false;
  const seen = new Set<JsonPrimitive>();
  for (const option of options) {
    const values = discriminatorValues(option, key);
    if (values === undefined) return false;
    for (const value of values) {
      if (seen.has(value)) return false;
      seen.add(value);
    }
  }
  return true;
}

function unionView(def: ZodDef): UnionView | Opaque {
  const options = schemaList(def, "options");
  if (options instanceof Opaque) return options;
  const list = readChecks(def, new Set());
  if (list instanceof Opaque) return list;
  const exclusive = def.inclusive === false;
  const disjoint = options.length <= 1 || disjointDiscriminators(def, options);
  return {
    kind: "union",
    unmodeled: list.unmodeled,
    options,
    exclusive,
    disjoint,
  };
}

/** Base types whose `optin` is `undefined`, so Zod requires the tuple slot to be present. */
const REQUIRED_ITEM_TYPES = new Set([
  "string",
  "number",
  "boolean",
  "null",
  "literal",
  "enum",
  "unknown",
  "any",
  "never",
  "array",
  "tuple",
  "object",
]);

/** Whether Zod requires the slot of this tuple item. Zod reads `optin`, which unions, `lazy`, and `pipe` propagate. */
function isRequiredItem(schema: $ZodType): boolean {
  let current: $ZodType | Opaque = schema;
  while (!(current instanceof Opaque)) {
    const def = definition(current);
    if (def.type !== "nullable" && def.type !== "readonly")
      return REQUIRED_ITEM_TYPES.has(def.type);
    current = childSchema(def, "innerType");
  }
  return false;
}

function tupleView(def: ZodDef): TupleView | Opaque {
  const items = schemaList(def, "items");
  if (items instanceof Opaque) return items;
  if (!items.every(isRequiredItem)) {
    return opaque("tuple schema has items that may be omitted");
  }
  const list = readChecks(def, new Set());
  if (list instanceof Opaque) return list;
  const restValue = dataProperty(def, "rest");
  let rest: $ZodType | undefined;
  if (restValue !== undefined && restValue !== null) {
    if (!isZodSchema(restValue)) return opaque("tuple schema has an unreadable rest schema");
    rest = restValue;
  }
  return { kind: "tuple", unmodeled: list.unmodeled, items, rest };
}

const ARRAY_CHECKS = new Set(["min_length", "max_length", "length_equals"]);
const WRAPPERS: Readonly<Record<string, WrapperView["kind"]>> = {
  optional: "optional",
  nullable: "nullable",
  default: "default",
  prefault: "prefault",
  readonly: "readonly",
};

/** Read one level of `schema`. Never runs getters, `def.defaultValue`, or Zod parsing. */
export function viewOf(schema: $ZodType): View {
  const def = definition(schema);
  if (def.coerce === true) return opaque(`\`${def.type}\` schema coerces its input`);
  const wrapper = WRAPPERS[def.type];
  if (wrapper !== undefined) {
    const inner = childSchema(def, "innerType");
    if (inner instanceof Opaque) return inner;
    const list = readChecks(def, new Set());
    if (list instanceof Opaque) return list;
    return { kind: wrapper, unmodeled: list.unmodeled, inner };
  }
  switch (def.type) {
    case "string":
      return stringView(def);
    case "number":
      return numberView(def);
    case "boolean":
      return valuesView(def, [false, true]);
    case "null":
      return valuesView(def, [null]);
    case "literal": {
      const values = dataProperty(def, "values");
      if (!Array.isArray(values)) return opaque("literal schema has unreadable values");
      return valuesView(def, values);
    }
    case "enum": {
      const values = enumValues(def);
      return values instanceof Opaque ? values : valuesView(def, values);
    }
    case "unknown":
    case "any":
    case "never": {
      const list = readChecks(def, new Set());
      if (list instanceof Opaque) return list;
      return { kind: def.type === "never" ? "never" : "unknown", unmodeled: list.unmodeled };
    }
    case "array": {
      const element = childSchema(def, "element");
      if (element instanceof Opaque) return element;
      const list = readChecks(def, ARRAY_CHECKS);
      if (list instanceof Opaque) return list;
      const lengths = lengthBounds(def, list);
      if (lengths instanceof Opaque) return lengths;
      return { kind: "array", unmodeled: list.unmodeled, element, ...lengths };
    }
    case "tuple":
      return tupleView(def);
    case "object":
      return objectView(def);
    case "union":
      return unionView(def);
    case "pipe":
      return opaque(
        dataProperty(def, "transform") === undefined
          ? "`pipe` and `transform` schemas are not inspected"
          : "codec schemas are not inspected",
      );
    default:
      return opaque(`\`${def.type}\` schemas are not supported`);
  }
}

/**
 * What Zod outputs for a missing value under `optional`.
 * `filled`: a `default` under `nullable` and `readonly` always outputs a value.
 * `absent`: no `default`, `prefault`, or `catch` is reachable, so the value stays missing.
 * `unknown`: a `prefault` value is parsed by its inner type and is not read, and a failed parse
 * makes `optional` output `undefined`; or a union option or uninspected schema may fill it in.
 * Every uninspected union option counts as `unknown`, because Zod before 4.5 may run it.
 * `cause` is set when an uninspected schema is the reason.
 */
export type MissingValue =
  | { readonly kind: "filled" }
  | { readonly kind: "absent" }
  | { readonly kind: "unknown"; readonly cause: Opaque | undefined };

const FILLED: MissingValue = { kind: "filled" };
const ABSENT: MissingValue = { kind: "absent" };
const UNPROVEN: MissingValue = { kind: "unknown", cause: undefined };

/**
 * Schema types that substitute a missing value (`default`, `prefault`, `catch`) or pass it to
 * a schema that may. Zod runs a schema on a missing value under `optional` only through these.
 */
const MAY_FILL_MISSING = new Set([
  "default",
  "prefault",
  "catch",
  "optional",
  "nullable",
  "readonly",
  "union",
  "pipe",
  "lazy",
]);

export function missingUnderOptional(schema: $ZodType): MissingValue {
  const view = viewOf(schema);
  switch (view.kind) {
    case "default":
      return FILLED;
    case "prefault":
      return UNPROVEN;
    case "opaque":
      return MAY_FILL_MISSING.has(definition(schema).type)
        ? { kind: "unknown", cause: view }
        : ABSENT;
    case "union": {
      let undecided: MissingValue | undefined;
      for (const option of view.options) {
        // Zod before 4.5 runs every option on a missing value when any option is optional, so an
        // uninspected option may invent a value even if it would leave the key absent on its own.
        const optionView = viewOf(option);
        if (optionView.kind === "opaque") return { kind: "unknown", cause: optionView };
        const missing = missingUnderOptional(option);
        if (missing.kind === "absent") continue;
        if (missing.kind === "unknown" && missing.cause !== undefined) return missing;
        undecided ??= missing.kind === "unknown" ? missing : UNPROVEN;
      }
      return undecided ?? ABSENT;
    }
    case "optional":
    case "nullable":
    case "readonly":
      return missingUnderOptional(view.inner);
    default:
      return ABSENT;
  }
}
