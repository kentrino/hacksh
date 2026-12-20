import type { $ZodType } from "zod/v4/core";

/** One JSON value on stdin or stdout. */
export interface PipeJson<S extends $ZodType = $ZodType> {
  readonly framing: "json";
  readonly schema: S;
  /** On output, allow a successful exit without emitting the value. */
  readonly empty: boolean;
}

/** One compact JSON value per line on stdin or stdout. */
export interface PipeJsonLines<S extends $ZodType = $ZodType> {
  readonly framing: "jsonLines";
  readonly schema: S;
}

export type PipeEnd<S extends $ZodType = $ZodType> = PipeJson<S> | PipeJsonLines<S>;

function isZodSchema(value: unknown): value is $ZodType {
  return typeof value === "object" && value !== null && "_zod" in value;
}

function assertZodSchema(schema: unknown): void {
  if (!isZodSchema(schema)) throw new TypeError("Pipe schema must be a Zod schema");
}

/** Describe the stdin or stdout format of a pipe command. */
export const pipe: {
  json<S extends $ZodType>(schema: S, options?: { empty?: boolean }): PipeJson<S>;
  jsonLines<S extends $ZodType>(schema: S): PipeJsonLines<S>;
} = Object.freeze({
  json<S extends $ZodType>(schema: S, options?: { empty?: boolean }): PipeJson<S> {
    assertZodSchema(schema);
    if (options !== undefined && (typeof options !== "object" || options === null)) {
      throw new TypeError("Pipe json options must be an object");
    }
    const empty = options?.empty ?? false;
    if (typeof empty !== "boolean")
      throw new TypeError("Pipe json option `empty` must be a boolean");
    return Object.freeze({ framing: "json", schema, empty });
  },
  jsonLines<S extends $ZodType>(schema: S): PipeJsonLines<S> {
    assertZodSchema(schema);
    return Object.freeze({ framing: "jsonLines", schema });
  },
});

export interface PipeContract {
  readonly input?: PipeEnd;
  readonly output?: PipeEnd;
}

function isPipeEnd(value: unknown): value is PipeEnd {
  if (typeof value !== "object" || value === null) return false;
  const end = value as { framing?: unknown; schema?: unknown; empty?: unknown };
  if (!isZodSchema(end.schema)) return false;
  if (end.framing === "jsonLines") return true;
  return end.framing === "json" && typeof end.empty === "boolean";
}

export function readPipeEnd(
  def: Record<string, unknown>,
  key: "input" | "output",
): PipeEnd | undefined {
  const end = def[key];
  if (end === undefined) return undefined;
  if (!isPipeEnd(end)) {
    throw new TypeError(`Pipe command \`${key}\` must be created by pipe.json or pipe.jsonLines`);
  }
  return end;
}
