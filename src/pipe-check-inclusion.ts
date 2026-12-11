import type { $ZodType } from "zod/v4/core";
import { judge, judgeAbsent, preview, type UnknownReason } from "./pipe-check-counter.ts";
import {
  Opaque,
  viewOf,
  type ArrayView,
  type BaseView,
  type Bound,
  type NumberView,
  type ObjectView,
  type Path,
  type StringView,
  type TupleView,
} from "./pipe-check-view.ts";

/** Why `upstream ⊆ downstream` could not be proven. */
export interface InclusionFailure {
  readonly reason: UnknownReason;
  readonly path: Path;
  readonly message: string;
}

type Proof = InclusionFailure | undefined;

function unproven(path: Path, message: string): InclusionFailure {
  return { reason: "unproven", path, message };
}

function opaqueFailure(path: Path, message: string): InclusionFailure {
  return { reason: "opaque-schema", path, message };
}

function hasDefault(schema: $ZodType): boolean {
  const view = viewOf(schema);
  if (view.kind === "default" || view.kind === "prefault") return true;
  if (view.kind === "optional" || view.kind === "nullable" || view.kind === "readonly") {
    return hasDefault(view.inner);
  }
  return false;
}

/**
 * Collect the values `schema` outputs as base views, and report whether it may output `undefined`.
 * Upstream `prefault` is read as its inner type, and custom checks are ignored: both only narrow the output.
 * Upstream `default` outputs its default value without the inner checks, and that value is not read,
 * so it and every opaque view may output anything, including `undefined`.
 */
function flattenOutput(schema: $ZodType, out: (BaseView | Opaque)[]): boolean {
  const view = viewOf(schema);
  switch (view.kind) {
    case "optional": {
      const innerUndefined = flattenOutput(view.inner, out);
      return hasDefault(view.inner) ? innerUndefined : true;
    }
    case "default":
      out.push(new Opaque("upstream `default` value is not inspected"));
      return true;
    case "prefault":
      flattenOutput(view.inner, out);
      return false;
    case "readonly":
      return flattenOutput(view.inner, out);
    case "nullable":
      out.push({ kind: "values", unmodeled: false, values: [null] });
      return flattenOutput(view.inner, out);
    case "union": {
      let mayBeUndefined = false;
      for (const option of view.options) {
        if (flattenOutput(option, out)) mayBeUndefined = true;
      }
      return mayBeUndefined;
    }
    case "unknown":
    case "opaque":
      out.push(view);
      return true;
    default:
      out.push(view);
      return false;
  }
}

/** Collect the alternatives `schema` accepts. Wrappers and unions with custom checks stay opaque. */
function flattenInput(schema: $ZodType, out: (BaseView | Opaque)[]): void {
  const view = viewOf(schema);
  if (view.kind === "opaque") {
    out.push(view);
    return;
  }
  if ((view.kind === "union" || "inner" in view) && view.unmodeled) {
    out.push(new Opaque(`\`${view.kind}\` schema has \`custom\` checks that are not inspected`));
    return;
  }
  switch (view.kind) {
    case "optional":
    case "default":
    case "prefault":
    case "readonly":
      flattenInput(view.inner, out);
      return;
    case "nullable":
      out.push({ kind: "values", unmodeled: false, values: [null] });
      flattenInput(view.inner, out);
      return;
    case "union":
      if (view.exclusive && !view.disjoint) {
        out.push(new Opaque("exclusive union options may overlap"));
        return;
      }
      for (const option of view.options) flattenInput(option, out);
      return;
    default:
      out.push(view);
  }
}

function lowerImplies(up: Bound, down: Bound): boolean {
  return up.value > down.value || (up.value === down.value && (down.inclusive || !up.inclusive));
}

function upperImplies(up: Bound, down: Bound): boolean {
  return up.value < down.value || (up.value === down.value && (down.inclusive || !up.inclusive));
}

function lengthsImplied(
  path: Path,
  what: string,
  up: { min: number; max: number },
  down: { min: number; max: number },
): Proof {
  if (up.min < down.min) return unproven(path, `downstream requires at least ${down.min} ${what}`);
  if (up.max > down.max) return unproven(path, `downstream allows at most ${down.max} ${what}`);
  return undefined;
}

/** Proves `upstream ⊆ downstream` over JSON values, or says why it could not. */
class Inclusion {
  /** Pairs being compared further up the stack. Values are finite, so a repeated pair holds by induction. */
  private readonly active = new Map<$ZodType, Set<$ZodType>>();

  includes(up: $ZodType, down: $ZodType, path: Path): Proof {
    let downs = this.active.get(up);
    if (downs?.has(down)) return undefined;
    if (downs === undefined) {
      downs = new Set();
      this.active.set(up, downs);
    }
    downs.add(down);
    try {
      const alternatives: (BaseView | Opaque)[] = [];
      flattenOutput(up, alternatives);
      for (const alternative of alternatives) {
        const failure = this.alternative(alternative, down, path);
        if (failure !== undefined) return failure;
      }
      return undefined;
    } finally {
      downs.delete(down);
    }
  }

  private alternative(up: BaseView | Opaque, down: $ZodType, path: Path): Proof {
    const downs: (BaseView | Opaque)[] = [];
    flattenInput(down, downs);
    // Every emitted value is JSON, so a plain `unknown` or `any` downstream accepts it whatever upstream is.
    if (downs.some((candidate) => candidate.kind === "unknown" && !candidate.unmodeled)) {
      return undefined;
    }
    if (up.kind === "opaque") return opaqueFailure(path, up.message);
    if (up.kind === "never") return undefined;
    if (up.kind === "values") {
      for (const value of up.values) {
        const result = judge(down, value, path);
        if (result.kind === "accept") continue;
        if (result.kind === "unknown") {
          return { reason: result.reason, path: result.path, message: result.message };
        }
        return up.unmodeled
          ? opaqueFailure(path, "upstream has `custom` checks that are not inspected")
          : unproven(result.path, `downstream rejects ${preview(value)}: ${result.message}`);
      }
      return undefined;
    }
    const failures: InclusionFailure[] = [];
    for (const candidate of downs) {
      if (candidate.kind === "opaque") continue;
      const comparable =
        candidate.kind === "unknown" ||
        candidate.kind === up.kind ||
        (up.kind === "tuple" && candidate.kind === "array");
      if (!comparable) continue;
      const failure = this.base(up, candidate, path);
      if (failure === undefined) return undefined;
      failures.push(failure);
    }
    const chosen = failures.find((failure) => failure.reason === "opaque-schema") ?? failures[0];
    if (chosen !== undefined) return chosen;
    const opaque = downs.find((candidate) => candidate.kind === "opaque");
    if (opaque !== undefined) return opaqueFailure(path, opaque.message);
    return unproven(path, `downstream does not accept upstream ${up.kind} values`);
  }

  private base(up: BaseView, down: BaseView, path: Path): Proof {
    const failure = this.structure(up, down, path);
    if (failure !== undefined) return failure;
    if (down.kind !== "opaque" && down.unmodeled) {
      return opaqueFailure(path, "downstream has `custom` checks that are not inspected");
    }
    return undefined;
  }

  private structure(up: BaseView, down: BaseView, path: Path): Proof {
    if (down.kind === "unknown") return undefined;
    if (up.kind === "string" && down.kind === "string") return stringIncluded(up, down, path);
    if (up.kind === "number" && down.kind === "number") return numberIncluded(up, down, path);
    if (up.kind === "array" && down.kind === "array") {
      return (
        lengthsImplied(path, "items", up, down) ??
        this.includes(up.element, down.element, [...path, 0])
      );
    }
    if (up.kind === "tuple" && down.kind === "array") return this.tupleInArray(up, down, path);
    if (up.kind === "tuple" && down.kind === "tuple") return this.tupleInTuple(up, down, path);
    if (up.kind === "object" && down.kind === "object") return this.object(up, down, path);
    return unproven(path, `downstream does not accept upstream ${up.kind} values`);
  }

  private tupleInArray(up: TupleView, down: ArrayView, path: Path): Proof {
    const length = {
      min: up.items.length,
      max: up.rest === undefined ? up.items.length : Infinity,
    };
    const failure = lengthsImplied(path, "items", length, down);
    if (failure !== undefined) return failure;
    for (const [index, item] of up.items.entries()) {
      const itemFailure = this.includes(item, down.element, [...path, index]);
      if (itemFailure !== undefined) return itemFailure;
    }
    return up.rest === undefined
      ? undefined
      : this.includes(up.rest, down.element, [...path, up.items.length]);
  }

  private tupleInTuple(up: TupleView, down: TupleView, path: Path): Proof {
    if (up.items.length < down.items.length) {
      return unproven(path, `downstream requires ${down.items.length} tuple items`);
    }
    const downRest = down.rest;
    if (downRest === undefined && (up.rest !== undefined || up.items.length > down.items.length)) {
      return unproven(path, `downstream allows only ${down.items.length} tuple items`);
    }
    for (const [index, item] of up.items.entries()) {
      const target = down.items[index] ?? (downRest as $ZodType);
      const failure = this.includes(item, target, [...path, index]);
      if (failure !== undefined) return failure;
    }
    if (up.rest === undefined) return undefined;
    return this.includes(up.rest, downRest as $ZodType, [...path, up.items.length]);
  }

  /** A field the upstream may leave out must be optional downstream. */
  private presence(field: $ZodType | undefined, down: $ZodType, path: Path): Proof {
    const alternatives: (BaseView | Opaque)[] = [];
    const mayBeAbsent = field === undefined || flattenOutput(field, alternatives);
    if (!mayBeAbsent) return undefined;
    const absent = judgeAbsent(down, path);
    if (absent.kind === "accept") return undefined;
    if (absent.kind === "unknown") return absent;
    const opaque = alternatives.find((alternative) => alternative.kind === "opaque");
    if (opaque !== undefined) return opaqueFailure(path, opaque.message);
    return unproven(path, "upstream may omit this key, but downstream requires it");
  }

  private object(up: ObjectView, down: ObjectView, path: Path): Proof {
    for (const [key, downField] of down.fields) {
      const fieldPath = [...path, key];
      const upField = up.fields.get(key);
      const failure =
        this.presence(upField, downField, fieldPath) ??
        (upField !== undefined
          ? this.includes(upField, downField, fieldPath)
          : up.rest.kind === "open"
            ? this.includes(up.rest.schema, downField, fieldPath)
            : undefined);
      if (failure !== undefined) return failure;
    }
    for (const [key, upField] of up.fields) {
      if (down.fields.has(key)) continue;
      const fieldPath = [...path, key];
      if (down.rest.kind === "strict") {
        return unproven(fieldPath, `downstream rejects the key \`${key}\` that upstream emits`);
      }
      if (down.rest.kind === "open") {
        const failure = this.includes(upField, down.rest.schema, fieldPath);
        if (failure !== undefined) return failure;
      }
    }
    if (up.rest.kind !== "open") return undefined;
    if (down.rest.kind === "strict") {
      return unproven(path, "upstream may emit undeclared keys, but downstream rejects them");
    }
    return down.rest.kind === "open"
      ? this.includes(up.rest.schema, down.rest.schema, path)
      : undefined;
  }
}

function stringIncluded(up: StringView, down: StringView, path: Path): Proof {
  const failure = lengthsImplied(path, "characters", up, down);
  if (failure !== undefined) return failure;
  for (const format of down.formats) {
    if (!up.formats.some((candidate) => candidate.key === format.key)) {
      return unproven(path, `downstream requires string format \`${format.format}\``);
    }
  }
  return undefined;
}

function numberIncluded(up: NumberView, down: NumberView, path: Path): Proof {
  if (down.int && !up.int) return unproven(path, "downstream requires an integer");
  if (!lowerImplies(up.lo, down.lo)) {
    return unproven(path, `downstream requires ${down.lo.inclusive ? ">=" : ">"} ${down.lo.value}`);
  }
  if (!upperImplies(up.hi, down.hi)) {
    return unproven(path, `downstream requires ${down.hi.inclusive ? "<=" : "<"} ${down.hi.value}`);
  }
  for (const divisor of down.multipleOf) {
    if (!up.multipleOf.includes(divisor)) {
      return unproven(path, `downstream requires a multiple of ${divisor}`);
    }
  }
  return undefined;
}

/** Prove that every JSON value `upstream` can output is accepted by `downstream`. */
export function proveInclusion(
  upstream: $ZodType,
  downstream: $ZodType,
): InclusionFailure | undefined {
  return new Inclusion().includes(upstream, downstream, []);
}
