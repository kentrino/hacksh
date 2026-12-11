import { describe, expect, it } from "vite-plus/test";
import { stringifyStrictJson } from "./strict-json.ts";

function failure(value: unknown): { message: string; path: readonly (string | number)[] } {
  const result = stringifyStrictJson(value);
  if (result.ok) throw new Error(`Expected a failure, got ${result.text}`);
  return { message: result.message, path: result.path };
}

const sparse: number[] = [];
sparse[1] = 1;

describe("stringifyStrictJson", () => {
  it.each([
    [null, "null"],
    [true, "true"],
    [false, "false"],
    [0, "0"],
    [-0, "0"],
    [1.5, "1.5"],
    ['a"b\n ', JSON.stringify('a"b\n ')],
    [[1, "x", null, [true]], '[1,"x",null,[true]]'],
    [{ a: 1, b: { c: [] } }, '{"a":1,"b":{"c":[]}}'],
    [{ 2: "two", 1: "one", z: 0 }, '{"1":"one","2":"two","z":0}'],
  ])("serializes %j as compact JSON", (value, text) => {
    expect(stringifyStrictJson(value)).toEqual({ ok: true, text });
    expect(text).toBe(JSON.stringify(value));
  });

  it("omits object keys whose value is undefined", () => {
    expect(stringifyStrictJson({ a: undefined, b: 1 })).toEqual({ ok: true, text: '{"b":1}' });
  });

  it("accepts objects with a null prototype", () => {
    const value = Object.assign(Object.create(null) as object, { a: 1 });
    expect(stringifyStrictJson(value)).toEqual({ ok: true, text: '{"a":1}' });
  });

  it("skips non-enumerable keys", () => {
    const value = Object.defineProperty({ a: 1 }, "hidden", { value: 2, enumerable: false });
    expect(stringifyStrictJson(value)).toEqual({ ok: true, text: '{"a":1}' });
  });

  it("accepts the same object at two places that are not a cycle", () => {
    const shared = { x: 1 };
    expect(stringifyStrictJson({ a: shared, b: [shared] })).toEqual({
      ok: true,
      text: '{"a":{"x":1},"b":[{"x":1}]}',
    });
  });

  it.each([
    ["top-level undefined", undefined, []],
    ["an undefined array element", [1, undefined], [1]],
    ["bigint", { n: 1n }, ["n"]],
    ["NaN", [Number.NaN], [0]],
    ["Infinity", { a: { b: Number.POSITIVE_INFINITY } }, ["a", "b"]],
    ["a function", { f: () => {} }, ["f"]],
    ["a symbol value", { s: Symbol("s") }, ["s"]],
    ["a Date", { at: new Date(0) }, ["at"]],
    ["a Map", new Map(), []],
    ["a class instance", { item: new (class Item {})() }, ["item"]],
    ["an array subclass", new (class List extends Array {})(), []],
    ["toJSON on a plain object", { a: { toJSON: () => 1 } }, ["a"]],
    ["a sparse array", { list: sparse }, ["list", 0]],
  ])("rejects %s", (_label, value, path) => {
    expect(failure(value).path).toEqual(path);
  });

  it("rejects accessor properties without calling the getter", () => {
    let called = false;
    const value = {
      get secret() {
        called = true;
        return 1;
      },
    };
    expect(failure({ outer: value })).toEqual({
      message: "Accessor properties are not allowed",
      path: ["outer", "secret"],
    });
    expect(called).toBe(false);
  });

  it("rejects array elements defined by accessors", () => {
    const list = [1, 2];
    Object.defineProperty(list, 1, { get: () => 2, enumerable: true });
    expect(failure(list).path).toEqual([1]);
  });

  it("rejects enumerable symbol keys and ignores non-enumerable ones", () => {
    expect(failure({ a: 1, [Symbol("k")]: 2 }).message).toBe("Symbol keys are not allowed");
    const hidden = Object.defineProperty({ a: 1 }, Symbol("k"), { value: 2, enumerable: false });
    expect(stringifyStrictJson(hidden)).toEqual({ ok: true, text: '{"a":1}' });
  });

  it("rejects circular references", () => {
    const value: Record<string, unknown> = { a: [] };
    (value.a as unknown[]).push(value);
    expect(failure(value)).toEqual({ message: "Circular reference", path: ["a", 0] });
  });
});
