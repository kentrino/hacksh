import { describe, expect, it } from "vite-plus/test";
import { assertExitCode, isExitCode } from "./exit-code.ts";

describe("exit codes", () => {
  it("accepts integers from 0 to 255", () => {
    for (const code of [0, 1, 255]) {
      expect(isExitCode(code)).toBe(true);
      expect(assertExitCode(code)).toBe(code);
    }
  });

  it("rejects other values with a TypeError", () => {
    for (const value of [-1, 256, 1.5, Number.NaN, Number.POSITIVE_INFINITY, "1", undefined]) {
      expect(isExitCode(value)).toBe(false);
      expect(() => assertExitCode(value)).toThrow(
        new TypeError("Exit code must be an integer from 0 to 255"),
      );
    }
    expect(() => assertExitCode(-1, "Bad code")).toThrow(new TypeError("Bad code"));
  });
});
