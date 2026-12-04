import { globalRegistry, type $ZodObject, type $ZodType, type JSONSchemaMeta } from "zod/v4/core";
import type {} from "zod";
import type {} from "zod/v4";

interface ArgumentMeta extends JSONSchemaMeta {
  alias?: string | readonly string[];
  env?: string | false;
  valueName?: string;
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
      for (const key of ["valueName", "title", "description"] as const) {
        if (metadata[key] !== undefined && typeof metadata[key] !== "string") {
          throw new TypeError(`Argument metadata \`${key}\` must be a string`);
        }
      }
      alias ??= metadata.alias;
      valueName ??= metadata.valueName;
      env ??= metadata.env;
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
    choices: enumChoices(base),
  };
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
 * `undefined` means `defineCommand` rejects the schema.
 * Scalar options stay strings. `json` options are one JSON object.
 * `repeatable` options append every occurrence and stay absent when omitted.
 */
export interface NamedOptionForm {
  readonly repeatable: boolean;
  readonly json: boolean;
}

function elementKind(schema: $ZodType, seen: Set<$ZodType>): "scalar" | "json" | undefined {
  if (seen.has(schema)) return undefined;
  seen.add(schema);
  const current = unwrapInput(schema);
  const def = definition(current);
  if (def.type === "string" || def.type === "number") return "scalar";
  if (def.type === "enum" && allStrings(enumValues(current))) return "scalar";
  if (def.type === "literal" && allStrings(def.values)) return "scalar";
  if (def.type === "object" || def.type === "record") return "json";
  if (def.type === "union" && Array.isArray(def.options)) {
    const options = def.options as readonly $ZodType[];
    if (options.length === 0) return undefined;
    for (const option of options) {
      if (elementKind(option, seen) !== "scalar") return undefined;
    }
    return "scalar";
  }
  return undefined;
}

/** Classify a named option after unwrapping optional, default, and pipe input. */
export function namedOptionForm(schema: $ZodType): NamedOptionForm | undefined {
  const def = definition(unwrapInput(schema));
  if (def.type === "tuple" || def.type === "map" || def.type === "set") return undefined;
  if (def.type === "object" || def.type === "record") return { repeatable: false, json: true };
  if (def.type === "array") {
    const kind = elementKind(def.element as $ZodType, new Set());
    if (kind === undefined) return undefined;
    return { repeatable: true, json: kind === "json" };
  }
  return { repeatable: false, json: false };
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
