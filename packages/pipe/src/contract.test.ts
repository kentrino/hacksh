import { describe, it, expect, expectTypeOf } from "vite-plus/test";
import { z } from "zod";
import { pipe, type PipeJson, type PipeJsonLines } from "./index.ts";
const HookInput = z.object({ tool: z.string() });
const Package = z.object({ name: z.string(), version: z.string() });
describe("pipe descriptors", () => {
  it("returns frozen json and jsonLines descriptors", () => {
    const json = pipe.json(HookInput);
    expect(json).toEqual({ framing: "json", schema: HookInput, empty: false });
    expect(Object.isFrozen(json)).toBe(true);
    expect(pipe.json(HookInput, { empty: true }).empty).toBe(true);
    const lines = pipe.jsonLines(Package);
    expect(lines).toEqual({ framing: "jsonLines", schema: Package });
    expect(Object.isFrozen(lines)).toBe(true);
    expectTypeOf(json).toEqualTypeOf<PipeJson<typeof HookInput>>();
    expectTypeOf(lines).toEqualTypeOf<PipeJsonLines<typeof Package>>();
  });

  it("rejects values that are not Zod schemas and a non-boolean empty", () => {
    expect(() => pipe.json({} as never)).toThrow(TypeError);
    expect(() => pipe.jsonLines("x" as never)).toThrow(TypeError);
    expect(() => pipe.json(HookInput, { empty: "yes" as never })).toThrow(TypeError);
    expect(() => pipe.json(HookInput, null as never)).toThrow(TypeError);
  });
});
