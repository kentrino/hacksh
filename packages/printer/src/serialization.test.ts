import { HackshError } from "@hacksh/errors";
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

  it("summarizes HackshError values inside class instances and toJSON results", () => {
    class Box {
      constructor(readonly error: Error) {}
    }

    const pipeError = new HackshError("bad pipe", {
      kind: "pipe",
      reason: "invalid-value",
      issues: [{ path: ["status"], message: "Expected string" }],
    });

    expect(normalizeJson(new Box(pipeError))).toMatchObject({
      error: {
        kind: "pipe",
        name: "HackshError",
        message: "bad pipe",
        reason: "invalid-value",
        issues: [{ path: ["status"], message: "Expected string" }],
      },
    });
    expect(
      normalizeJson({
        toJSON() {
          return { nested: pipeError };
        },
      }),
    ).toMatchObject({
      nested: {
        kind: "pipe",
        name: "HackshError",
        message: "bad pipe",
        reason: "invalid-value",
      },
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
