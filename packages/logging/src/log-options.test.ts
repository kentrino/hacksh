import { expect, it } from "vite-plus/test";
import { parseLogLevelOverride, validateLogDestinations } from "./index.ts";

it("accepts warn and identifies the source of invalid levels", () => {
  expect(parseLogLevelOverride("warn", "APP_LOG_LEVEL")).toEqual({ level: "warning" });
  expect(parseLogLevelOverride("loud", "APP_LOG_LEVEL")).toEqual({
    message: expect.stringContaining('APP_LOG_LEVEL value "loud"'),
  });
});

it("applies defaults independently and identifies invalid destinations by index", () => {
  expect(
    validateLogDestinations([{ file: "a", level: "error" }, { file: "b" }, { dir: "logs" }]),
  ).toEqual([
    { file: "a", level: "error", format: "jsonl", append: true },
    { file: "b", level: "trace", format: "jsonl", append: true },
    { dir: "logs", level: "trace", format: "jsonl" },
  ]);
  expect(validateLogDestinations(undefined)).toEqual([]);
  expect(() => validateLogDestinations([{ file: "a" }, { dir: "" }])).toThrow("log[1].dir");
});
