import {
  clone,
  globalRegistry,
  type $ZodObject,
  type $ZodType,
  type JSONSchemaMeta,
} from "zod/v4/core";
import type {} from "zod";
import type {} from "zod/v4";

interface ArgumentMeta extends JSONSchemaMeta {
  alias?: string | readonly string[];
  env?: string | false;
  config?: string | false;
  valueName?: string;
  /** When true, help and provenance omit the raw value. The field name is not enough. */
  secret?: boolean;
}

declare module "zod" {
  interface GlobalMeta extends ArgumentMeta {}
}

declare module "zod/v4" {
  interface GlobalMeta extends ArgumentMeta {}
}

export type ArgsSchema = $ZodObject;
export type EmptyArgs = $ZodObject<{}>;

export const POSITIONALS_KEY = "positionals";

export interface ArgInfo {
  readonly takesValue: boolean;
  readonly required: boolean;
  readonly defaultValue: unknown;
  readonly description: string | undefined;
  readonly title: string | undefined;
  readonly alias: string | readonly string[] | undefined;
  readonly valueName: string | undefined;
  readonly env: string | false | undefined;
  readonly config: string | false | undefined;
  readonly secret: boolean;
  readonly choices: readonly string[] | undefined;
}

export interface Positional {
  readonly schema: $ZodType;
  readonly label: string;
}

export interface Positionals {
  readonly items: readonly Positional[];
  readonly rest: Positional | undefined;
}

type ZodDef = Record<string, unknown> & { type: string };

function definition(schema: $ZodType): ZodDef {
  return schema._zod.def as ZodDef;
}

function innerSchema(def: ZodDef): $ZodType | undefined {
  switch (def.type) {
    case "optional":
    case "nonoptional":
    case "nullable":
    case "default":
    case "prefault":
    case "catch":
    case "readonly":
      return def.innerType as $ZodType;
    case "pipe":
      return def.in as $ZodType;
    default:
      return undefined;
  }
}

/** Read only the common zod/v4/core definition and registry structures. */
export function readArgInfo(schema: $ZodType): ArgInfo {
  let current: $ZodType | undefined = schema;
  let required = true;
  let defaultValue: unknown;
  let description: string | undefined;
  let title: string | undefined;
  let alias: string | readonly string[] | undefined;
  let valueName: string | undefined;
  let env: string | false | undefined;
  let config: string | false | undefined;
  let secret: boolean | undefined;

  while (current) {
    const metadata = globalRegistry.get(current);
    if (metadata) {
      if (
        metadata.alias !== undefined &&
        typeof metadata.alias !== "string" &&
        !(
          Array.isArray(metadata.alias) &&
          metadata.alias.every((value) => typeof value === "string")
        )
      ) {
        throw new TypeError("Argument metadata `alias` must be a string or an array of strings");
      }
      if (
        metadata.env !== undefined &&
        typeof metadata.env !== "string" &&
        metadata.env !== false
      ) {
        throw new TypeError("Argument metadata `env` must be a string or false");
      }
      if (
        metadata.config !== undefined &&
        typeof metadata.config !== "string" &&
        metadata.config !== false
      ) {
        throw new TypeError("Argument metadata `config` must be a string or false");
      }
      if (typeof metadata.config === "string") parseConfigKey(metadata.config);
      if (metadata.secret !== undefined && typeof metadata.secret !== "boolean") {
        throw new TypeError("Argument metadata `secret` must be a boolean");
      }
      for (const key of ["valueName", "title", "description"] as const) {
        if (metadata[key] !== undefined && typeof metadata[key] !== "string") {
          throw new TypeError(`Argument metadata \`${key}\` must be a string`);
        }
      }
      alias ??= metadata.alias;
      valueName ??= metadata.valueName;
      env ??= metadata.env;
      config ??= metadata.config;
      secret ??= metadata.secret;
    }
    description ??= metadata?.description;
    title ??= metadata?.title;

    const def = definition(current);
    if (def.type === "optional" || def.type === "default" || def.type === "prefault") {
      required = false;
    }
    if (def.type === "default" && defaultValue === undefined) defaultValue = def.defaultValue;
    current = innerSchema(def);
  }

  const base = unwrapInput(schema);
  return {
    takesValue: definition(base).type !== "boolean",
    required,
    defaultValue,
    description,
    title,
    alias,
    valueName,
    env,
    config,
    secret: secret === true,
    choices: enumChoices(base),
  };
}

/** Split a `.meta({ config })` key into path segments. */
export function parseConfigKey(key: string): readonly string[] {
  const segments = key.split(".");
  if (
    key === "" ||
    segments.some(
      (segment) =>
        segment === "" ||
        /\s/.test(segment) ||
        segment.includes("/") ||
        segment.includes("\\") ||
        segment === "." ||
        segment === "..",
    )
  ) {
    throw new TypeError(`Config key \`${key}\` must use dot-separated non-empty segments`);
  }
  return segments;
}

/**
 * Config key for a named option.
 * `false` and a missing result mean the option is not read from config.
 * The default path is the subcommand keys under the root name, then the option key.
 */
export function optionConfigKey(
  key: string,
  schema: $ZodType,
  commandPath: readonly string[] | undefined,
): readonly string[] | undefined {
  const configured = readArgInfo(schema).config;
  if (configured === false) return undefined;
  if (typeof configured === "string") return parseConfigKey(configured);
  return [...(commandPath ?? []).slice(1), key];
}

/** Read the `positionals` tuple or array schema that declares positional arguments. */
export function readPositionals(shape: Record<string, $ZodType>): Positionals | undefined {
  const field = shape[POSITIONALS_KEY];
  if (!field) return undefined;
  const def = definition(unwrapInput(field));
  let items: readonly $ZodType[];
  let rest: $ZodType | undefined;
  if (def.type === "tuple") {
    items = def.items as readonly $ZodType[];
    rest = (def.rest as $ZodType | null) ?? undefined;
  } else if (def.type === "array") {
    items = [];
    rest = def.element as $ZodType;
  } else {
    throw new TypeError("Positional arguments `positionals` must use a tuple or array schema");
  }
  return {
    items: items.map((schema, index) => ({
      schema,
      label: readArgInfo(schema).title ?? `ARG${index + 1}`,
    })),
    rest: rest && { schema: rest, label: readArgInfo(rest).title ?? "ARGS" },
  };
}

function enumChoices(schema: $ZodType): readonly string[] | undefined {
  const def = definition(schema);
  const candidate = def.type === "array" ? unwrapInput(def.element as $ZodType) : schema;
  const candidateDef = definition(candidate);
  if (candidateDef.type !== "enum") return undefined;
  const values = candidate._zod.values;
  return values ? [...values].map(String) : undefined;
}

/** Whether the schema accepts an array after removing supported input wrappers. */
export function isArrayInput(schema: $ZodType): boolean {
  return definition(unwrapInput(schema)).type === "array";
}

/**
 * How a named option is written on the command line.
 * `single` options take one scalar. `json` options take one JSON object.
 * `repeatable` options collect scalar values and stay absent when omitted.
 */
export type NamedOptionForm = "single" | "json" | "repeatable";

function isScalarElement(schema: $ZodType, active: Set<$ZodType>): boolean {
  const current = unwrapInput(schema);
  const def = definition(current);
  if (def.type === "string" || def.type === "number") return true;
  if (def.type === "enum") return allStrings(enumValues(current));
  if (def.type === "literal") return allStrings(def.values);
  if (def.type !== "union" || !Array.isArray(def.options) || active.has(current)) return false;
  const options = def.options as readonly $ZodType[];
  active.add(current);
  const scalar = options.length > 0 && options.every((option) => isScalarElement(option, active));
  active.delete(current);
  return scalar;
}

/** Classify the unwrapped input, or return `undefined` for an unsupported named option. */
export function namedOptionForm(schema: $ZodType): NamedOptionForm | undefined {
  const def = definition(unwrapInput(schema));
  if (def.type === "tuple" || def.type === "map" || def.type === "set") return undefined;
  if (def.type === "object" || def.type === "record") return "json";
  if (def.type === "array") {
    return isScalarElement(def.element as $ZodType, new Set()) ? "repeatable" : undefined;
  }
  return "single";
}

/** Phrase after "cannot use" for a named option `namedOptionForm` rejects. */
export function unsupportedNamedOptionPhrase(schema: $ZodType): string {
  const def = definition(unwrapInput(schema));
  if (def.type === "tuple") return "a tuple schema";
  if (def.type === "map") return "a map schema";
  if (def.type === "set") return "a set schema";
  if (def.type === "array") {
    const element = definition(unwrapInput(def.element as $ZodType));
    if (element.type === "boolean") return "an array of booleans";
    if (element.type === "array") return "an array of arrays";
    if (element.type === "object" || element.type === "record") {
      return `an array of ${element.type}s; only scalar arrays are supported`;
    }
    return `an array of ${element.type} values`;
  }
  return `a ${def.type} schema`;
}

function unwrapInput(schema: $ZodType): $ZodType {
  let current = schema;
  for (;;) {
    const inner = innerSchema(definition(current));
    if (!inner) return current;
    current = inner;
  }
}

export function schemaShape(schema: ArgsSchema): Record<string, $ZodType> {
  let current: $ZodType = schema;
  const seen = new Set<$ZodType>();
  while (!seen.has(current)) {
    seen.add(current);
    const def = definition(current);
    if (def.type !== "pipe") return def.shape as Record<string, $ZodType>;
    current = def.in as $ZodType;
  }
  return schema._zod.def.shape as Record<string, $ZodType>;
}

class PositionalAccessError extends Error {
  constructor() {
    super("Positional arguments are unavailable when descending into a subcommand");
  }
}

const skippedTransformOutputs = new WeakSet<object>();

function isSkippedOutput(value: unknown): boolean {
  return typeof value === "object" && value !== null && skippedTransformOutputs.has(value);
}

function guardPositionalsForCheck<T>(value: T): { guarded: T; deactivate: () => void } {
  if (typeof value !== "object" || value === null) {
    return { guarded: value, deactivate: () => {} };
  }
  let active = true;
  const guarded = new Proxy(value as object, {
    get(target, prop, receiver) {
      if (active && prop === POSITIONALS_KEY) throw new PositionalAccessError();
      return Reflect.get(target, prop, receiver);
    },
  }) as T;
  return {
    guarded,
    deactivate: () => {
      active = false;
    },
  };
}

function trackPositionalsForTransform<T>(
  value: T,
  onAccess: () => void,
): { guarded: T; deactivate: () => void } {
  if (typeof value !== "object" || value === null) {
    return { guarded: value, deactivate: () => {} };
  }
  let active = true;
  const guarded = new Proxy(value as object, {
    get(target, prop, receiver) {
      if (active && prop === POSITIONALS_KEY) {
        onAccess();
        return undefined;
      }
      return Reflect.get(target, prop, receiver);
    },
  }) as T;
  return {
    guarded,
    deactivate: () => {
      active = false;
    },
  };
}

interface ZodIssueLike {
  path?: readonly PropertyKey[];
  input?: unknown;
}

function finalizeCheckIssues(
  issues: ZodIssueLike[],
  start: number,
  guardedValue: unknown,
  rawValue: unknown,
): void {
  for (let index = issues.length - 1; index >= start; index -= 1) {
    const issue = issues[index];
    if (issue?.path?.[0] === POSITIONALS_KEY) {
      issues.splice(index, 1);
    } else if (issue && issue.input === guardedValue) {
      issue.input = rawValue;
    }
  }
}

interface ZodCheckLike {
  _zod?: {
    check?: (payload: { value: unknown; issues: ZodIssueLike[] }) => unknown;
    [key: string]: unknown;
  };
}

function wrapCheckForDescent(check: unknown): unknown {
  const original = (check as ZodCheckLike | undefined)?._zod?.check;
  if (typeof original !== "function") return check;
  return {
    _zod: {
      ...(check as ZodCheckLike)._zod,
      check(payload: { value: unknown; issues: ZodIssueLike[] }) {
        if (isSkippedOutput(payload.value)) return;
        const { guarded: guardedValue, deactivate } = guardPositionalsForCheck(payload.value);
        const guardedPayload = new Proxy(payload, {
          get(target, prop, receiver) {
            if (prop === "value") return guardedValue;
            return Reflect.get(target, prop, receiver);
          },
        });
        const issueStart = payload.issues.length;
        const finish = () => {
          deactivate();
          finalizeCheckIssues(payload.issues, issueStart, guardedValue, payload.value);
        };
        try {
          const result = original.call(this, guardedPayload);
          if (result && typeof (result as PromiseLike<unknown>).then === "function") {
            return (result as Promise<unknown>).then(
              () => {
                finish();
              },
              (error: unknown) => {
                finish();
                if (error instanceof PositionalAccessError) return;
                throw error;
              },
            );
          }
          finish();
          return result;
        } catch (error) {
          finish();
          if (error instanceof PositionalAccessError) return;
          throw error;
        }
      },
    },
  };
}

function wrapChecksForDescent(checks: unknown): unknown {
  return Array.isArray(checks) ? checks.map(wrapCheckForDescent) : checks;
}

function wrapTransformForDescent(schema: $ZodType): $ZodType {
  const def = definition(schema);
  if (def.type !== "transform" || typeof def.transform !== "function") return schema;
  const original = def.transform as (input: unknown, payload: unknown) => unknown;
  return clone(schema, {
    ...def,
    transform(input: unknown, payload: unknown) {
      if (isSkippedOutput(input)) return input;
      let accessedPositionals = false;
      const { guarded, deactivate } = trackPositionalsForTransform(input, () => {
        accessedPositionals = true;
      });
      const unwrap = (value: unknown) => {
        deactivate();
        return value === guarded ? input : value;
      };
      const skip = () => {
        deactivate();
        if (typeof input === "object" && input !== null) {
          const skipped = { ...(input as Record<string, unknown>) };
          skippedTransformOutputs.add(skipped);
          return skipped;
        }
        return input;
      };
      try {
        const result = original(guarded, payload);
        if (result && typeof (result as PromiseLike<unknown>).then === "function") {
          return (result as Promise<unknown>).then(unwrap, (error: unknown) => {
            if (accessedPositionals && error instanceof TypeError) return skip();
            deactivate();
            throw error;
          });
        }
        return unwrap(result);
      } catch (error) {
        if (accessedPositionals && error instanceof TypeError) return skip();
        deactivate();
        throw error;
      }
    },
  } as never);
}

/**
 * Return a derived schema with the `positionals` field omitted, preserving object-level
 * checks, refinements, catchall policies, and outer pipe/transform wrappers.
 * Checks and transforms that read `positionals` are skipped on descent instead of throwing.
 */
export function omitPositionals(schema: $ZodType): $ZodType {
  const def = definition(schema);
  if (def.type === "pipe") {
    const inner = omitPositionals(def.in as $ZodType);
    if (inner === def.in) return schema;
    return clone(schema, {
      ...def,
      in: inner,
      out: wrapTransformForDescent(def.out as $ZodType),
      checks: wrapChecksForDescent(def.checks),
    } as never);
  }
  if (def.type === "object") {
    const shape = { ...(def.shape as Record<string, $ZodType>) };
    if (!Object.hasOwn(shape, POSITIONALS_KEY)) return schema;
    delete shape[POSITIONALS_KEY];
    return clone(schema, {
      ...def,
      shape,
      checks: wrapChecksForDescent(def.checks),
    } as never);
  }
  return schema;
}

export type InputValueType = "string" | "number" | "boolean" | "json";

export interface InputShape {
  readonly valueType: InputValueType | undefined;
  readonly opaque: boolean;
}

const METADATA_CHECKS = new Set(["describe", "meta"]);

function checkKind(check: unknown): string | undefined {
  if (typeof check !== "object" || check === null) return undefined;
  const kind = (check as { _zod?: { def?: { check?: unknown } } })._zod?.def?.check;
  return typeof kind === "string" ? kind : undefined;
}

function hasValidatingChecks(def: ZodDef): boolean {
  // z.email() and z.int() store the constraint on the def. Method forms use def.checks.
  if (def.check !== undefined || def.format !== undefined) return true;
  if (!Array.isArray(def.checks)) return false;
  return def.checks.some((check) => {
    const kind = checkKind(check);
    return kind === undefined || !METADATA_CHECKS.has(kind);
  });
}

function enumValues(schema: $ZodType): unknown {
  return (schema._zod as { values?: unknown }).values;
}

function collectedValues(values: unknown): readonly unknown[] {
  if (values == null || typeof values !== "object") return [];
  if (Array.isArray(values)) return values;
  if (typeof (values as Iterable<unknown>)[Symbol.iterator] !== "function") return [];
  return [...(values as Iterable<unknown>)];
}

function allStrings(values: unknown): boolean {
  const list = collectedValues(values);
  return list.length > 0 && list.every((value) => typeof value === "string");
}

function valueTypeOf(schema: $ZodType, def: ZodDef): InputValueType | undefined {
  if (def.type === "string") return "string";
  if (def.type === "number") return "number";
  if (def.type === "boolean") return "boolean";
  if (def.type === "enum" && allStrings(enumValues(schema))) return "string";
  if (def.type === "literal" && allStrings(def.values)) return "string";
  return undefined;
}

function isSimpleBase(schema: $ZodType, def: ZodDef): boolean {
  if (def.type === "string" || def.type === "number" || def.type === "boolean") return true;
  return def.type === "enum" && allStrings(enumValues(schema));
}

/**
 * Best-effort CLI input hint.
 * `opaque` is true when the schema adds a check, refinement, or transform that `valueType` does not express.
 * zod/mini stores `describe` and `meta` as checks. Those checks do not validate input.
 */
export function readInputShape(schema: $ZodType): InputShape {
  let current = schema;
  let opaque = false;
  for (;;) {
    const def = definition(current);
    if (hasValidatingChecks(def)) opaque = true;
    if (
      def.type === "optional" ||
      def.type === "default" ||
      def.type === "prefault" ||
      def.type === "nullable" ||
      def.type === "readonly"
    ) {
      current = def.innerType as $ZodType;
      continue;
    }
    if (def.type === "pipe") {
      opaque = true;
      current = def.in as $ZodType;
      continue;
    }
    if (def.type === "object" || def.type === "record") {
      return { valueType: "json", opaque };
    }
    if (def.type === "array") {
      const element = readInputShape(def.element as $ZodType);
      return { valueType: element.valueType, opaque: opaque || element.opaque };
    }
    if (!isSimpleBase(current, def)) opaque = true;
    return { valueType: valueTypeOf(current, def), opaque };
  }
}

/**
 * True when this schema node, or a wrapper around it, adds a check, refinement, or transform.
 * Does not walk into object fields, tuple items, or array elements.
 */
export function schemaCarriesConstraint(schema: $ZodType): boolean {
  let current: $ZodType | undefined = schema;
  while (current) {
    const def = definition(current);
    if (def.type === "pipe" || hasValidatingChecks(def)) return true;
    current = innerSchema(def);
  }
  return false;
}
