import { describe, expect, it } from "vite-plus/test";
import { normalizeJson } from "./serialization.ts";

describe("normalizeJson", () => {
  it("summarizes plain Error values with cause, properties, and circular references", () => {
    const cause = new Error("root");
    const err = Object.assign(new Error("outer", { cause }), { code: "E_TEST" });
    (err as { self?: unknown }).self = err;

    const normalized = normalizeJson(err) as Record<string, unknown>;
    expect(normalized).toMatchObject({
      kind: "error",
      name: "Error",
      message: "outer",
      cause: { kind: "error", name: "Error", message: "root" },
      properties: { code: "E_TEST", self: "[Circular]" },
    });
  });

  it("uses a custom summarizeError hook for errors inside class instances and toJSON results", () => {
    class Box {
      constructor(readonly error: Error) {}
    }

    const custom = new Error("boom");
    const summarizeError = (error: Error) => ({ kind: "custom", label: error.message });

    expect(normalizeJson(new Box(custom), { summarizeError })).toEqual({
      error: { kind: "custom", label: "boom" },
    });
    expect(
      normalizeJson(
        {
          toJSON() {
            return { nested: custom };
          },
        },
        { summarizeError },
      ),
    ).toEqual({
      nested: { kind: "custom", label: "boom" },
    });
  });

  it("replaces throwing array elements and broken iterables with [Unserializable]", () => {
    const arr: unknown[] = [];
    Object.defineProperty(arr, 0, {
      enumerable: true,
      get() {
        throw new Error("unreadable");
      },
    });
    const brokenMap = new Map<unknown, unknown>();
    brokenMap[Symbol.iterator] = () => {
      throw new Error("broken iterator");
    };

    expect(normalizeJson({ arr, brokenMap })).toEqual({
      arr: ["[Unserializable]"],
      brokenMap: "[Unserializable]",
    });
  });
});
