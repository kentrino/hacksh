export type StrictJsonResult =
  | { ok: true; text: string }
  | { ok: false; message: string; path: readonly (string | number)[] };

class StrictJsonFailure {
  readonly message: string;
  readonly path: readonly (string | number)[];

  constructor(message: string, path: readonly (string | number)[]) {
    this.message = message;
    this.path = path;
  }
}

/**
 * Serialize `value` as compact JSON, rejecting anything `JSON.parse` would not return unchanged.
 * Object keys whose value is `undefined` are omitted. Getters and `toJSON` are never called.
 */
export function stringifyStrictJson(value: unknown): StrictJsonResult {
  const path: (string | number)[] = [];
  const ancestors = new Set<object>();
  const fail = (message: string): never => {
    throw new StrictJsonFailure(message, [...path]);
  };

  const ownValue = (target: object, key: string): { present: boolean; value: unknown } => {
    const descriptor = Object.getOwnPropertyDescriptor(target, key);
    if (descriptor === undefined) return { present: false, value: undefined };
    if (!("value" in descriptor)) fail("Accessor properties are not allowed");
    return { present: true, value: descriptor.value };
  };

  const write = (item: unknown): string => {
    switch (typeof item) {
      case "string":
        return JSON.stringify(item);
      case "boolean":
        return item ? "true" : "false";
      case "number":
        if (!Number.isFinite(item)) fail(`Number ${String(item)} is not finite`);
        return JSON.stringify(item);
      case "undefined":
        return fail("undefined is not a JSON value");
      case "bigint":
        return fail("bigint is not a JSON value");
      case "symbol":
        return fail("symbol is not a JSON value");
      case "function":
        return fail("function is not a JSON value");
    }
    if (item === null) return "null";
    const target = item as object;
    if (ancestors.has(target)) fail("Circular reference");
    if ("toJSON" in target) fail("Values with toJSON are not allowed");
    ancestors.add(target);
    try {
      return Array.isArray(target) ? writeArray(target) : writeObject(target);
    } finally {
      ancestors.delete(target);
    }
  };

  const writeArray = (array: readonly unknown[]): string => {
    if (Object.getPrototypeOf(array) !== Array.prototype) fail("Array subclasses are not allowed");
    const parts: string[] = [];
    for (let index = 0; index < array.length; index += 1) {
      path.push(index);
      const element = ownValue(array, String(index));
      if (!element.present) fail("Sparse arrays are not allowed");
      parts.push(write(element.value));
      path.pop();
    }
    return `[${parts.join(",")}]`;
  };

  const writeObject = (object: object): string => {
    const prototype = Object.getPrototypeOf(object);
    if (prototype !== Object.prototype && prototype !== null) {
      fail("Only plain objects are allowed");
    }
    for (const symbol of Object.getOwnPropertySymbols(object)) {
      if (Object.getOwnPropertyDescriptor(object, symbol)?.enumerable) {
        fail("Symbol keys are not allowed");
      }
    }
    const parts: string[] = [];
    for (const key of Object.getOwnPropertyNames(object)) {
      if (!Object.getOwnPropertyDescriptor(object, key)?.enumerable) continue;
      path.push(key);
      const property = ownValue(object, key);
      if (property.value !== undefined) {
        parts.push(`${JSON.stringify(key)}:${write(property.value)}`);
      }
      path.pop();
    }
    return `{${parts.join(",")}}`;
  };

  try {
    return { ok: true, text: write(value) };
  } catch (error) {
    if (error instanceof StrictJsonFailure) {
      return { ok: false, message: error.message, path: error.path };
    }
    throw error;
  }
}
