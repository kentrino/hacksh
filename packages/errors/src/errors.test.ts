import { describe, expect, expectTypeOf, it } from "vite-plus/test";
import {
  assertExitCode,
  HackshError,
  isExitCode,
  summarizeError,
  summarizeErrors,
  summarizeUnexpectedError,
  type ConfigErrorReason,
  type ErrorDetailOf,
  type ExecFailure,
  type ExecFailureReason,
  type HackshErrorDetail,
  type HackshErrorKind,
  type HackshErrorSummary,
  type HackshErrorSummaryKind,
  type NonInteractiveReason,
  type PipeErrorReason,
  type PromptErrorDetails,
  type PromptErrorReason,
  type StdinErrorReason,
  type StdinIssue,
  type StdinIssueSummary,
  type UsageErrorReason,
  type UsageErrorRoute,
  type ValidationIssue,
  type ValidationIssueSummary,
} from "./index.ts";

function summarizeAs<K extends HackshErrorSummaryKind>(
  error: unknown,
  kind: K,
): Extract<HackshErrorSummary, { kind: K }> {
  const summary = summarizeError(error);
  expect(summary.kind).toBe(kind);
  return summary as Extract<HackshErrorSummary, { kind: K }>;
}

const sampleExecFailure: ExecFailure = {
  status: "failed",
  reason: "exit-code",
  exitCode: 1,
  command: { file: "git", args: ["status", "--secret=top"], cwd: "/private/repo" },
  stdout: "secret stdout payload",
  stderr: "secret stderr payload",
};

describe("exit code helpers", () => {
  it("accepts integers in 0..255 and rejects all other values", () => {
    expect(isExitCode(0)).toBe(true);
    expect(isExitCode(1)).toBe(true);
    expect(isExitCode(130)).toBe(true);
    expect(isExitCode(255)).toBe(true);
    expect(assertExitCode(0)).toBe(0);
    expect(assertExitCode(255)).toBe(255);

    for (const invalid of [
      -1,
      256,
      1.5,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      "0",
      null,
      undefined,
    ]) {
      expect(isExitCode(invalid)).toBe(false);
      expect(() => assertExitCode(invalid)).toThrow(TypeError);
    }
    expect(() => assertExitCode(-1, "custom message")).toThrow(new TypeError("custom message"));
  });
});

describe("HackshError construction and runtime validation", () => {
  it("defaults to empty message and kind 'error'", () => {
    const error = new HackshError();
    expect(error).toBeInstanceOf(Error);
    expect(error).toBeInstanceOf(HackshError);
    expect(error.name).toBe("HackshError");
    expect(error.message).toBe("");
    expect(error.detail).toEqual({ kind: "error" });
  });

  it("owns a shallow copy of detail and preserves subclass names", () => {
    const shared = Object.freeze({ kind: "usage" as const });
    const error = new HackshError("bad usage", shared);
    expect(error.detail).toEqual(shared);
    expect(error.detail).not.toBe(shared);
    expect(Object.isExtensible(error.detail)).toBe(true);

    class NotFoundError extends HackshError {}
    const sub = new NotFoundError("missing");
    expect(sub.name).toBe("NotFoundError");
    expect(summarizeError(sub).name).toBe("NotFoundError");
  });

  it("constructs all 9 kinds with non-enumerable private detail", () => {
    const cause = new Error("root cause");
    const cases: readonly [HackshErrorKind, HackshErrorDetail][] = [
      ["error", { kind: "error" }],
      [
        "usage",
        {
          kind: "usage",
          reason: "unknown-command",
          route: { commandPath: ["tool"], token: "nope", candidates: ["run"] },
        },
      ],
      [
        "validation",
        {
          kind: "validation",
          reason: "invalid-arguments",
          issues: [{ arg: "--port", message: "bad", reason: "invalid-value", option: "port" }],
          route: { commandPath: ["tool"] },
        },
      ],
      ["config", { kind: "config", reason: "parse", file: "tool.json", line: 3, column: 7 }],
      ["exec", { kind: "exec", result: sampleExecFailure }],
      ["exit", { kind: "exit", exitCode: 42 }],
      [
        "pipe",
        {
          kind: "pipe",
          reason: "invalid-value",
          issues: [{ message: "Expected string", path: ["name"], code: "invalid_type" }],
        },
      ],
      [
        "prompt",
        {
          kind: "prompt",
          reason: "non-interactive",
          prompt: { kind: "select", message: "Env", choices: ["dev", "prod"] },
          nonInteractiveReason: "ci",
        },
      ],
      [
        "stdin",
        {
          kind: "stdin",
          reason: "invalid-value",
          line: 2,
          issues: [{ message: "Expected number", path: ["count"], code: "invalid_type" }],
        },
      ],
    ];

    expect(cases).toHaveLength(9);
    for (const [kind, detail] of cases) {
      const error = new HackshError(`msg:${kind}`, detail, { cause });
      expect(error.name).toBe("HackshError");
      expect(error.message).toBe(`msg:${kind}`);
      expect(error.cause).toBe(cause);
      expect(error.detail).toEqual(detail);
      expect(Object.keys(error)).not.toContain("detail");
      expect({ ...(error as unknown as Record<string, unknown>) }).not.toHaveProperty("detail");
      expect(JSON.stringify(error)).not.toContain("secret stdout payload");
      expect(JSON.stringify(error)).not.toContain("secret stderr payload");
    }
  });

  it("rejects non-object details, legacy ErrorOptions passed as detail, and unknown kinds", () => {
    const invalidDetails: readonly unknown[] = [
      null,
      "error",
      123,
      true,
      [],
      {},
      { cause: new Error("legacy options") },
      { kind: "unknown" },
      { kind: "thrown" },
      { kind: "unexpected" },
      { kind: 123 },
    ];
    for (const detail of invalidDetails) {
      expect(() => new HackshError("msg", detail as HackshErrorDetail)).toThrow(TypeError);
    }
  });

  it("validates exitCode for kind 'exit'", () => {
    expect(new HackshError("", { kind: "exit", exitCode: 0 }).detail).toEqual({
      kind: "exit",
      exitCode: 0,
    });
    expect(new HackshError("", { kind: "exit", exitCode: 255 }).detail).toEqual({
      kind: "exit",
      exitCode: 255,
    });
    for (const exitCode of [-1, 256, 1.5, Number.NaN]) {
      expect(() => new HackshError("bad", { kind: "exit", exitCode })).toThrow(TypeError);
    }
  });

  it("strips nonInteractiveReason from prompt detail when reason is not 'non-interactive'", () => {
    const cancelled = new HackshError("cancelled", {
      kind: "prompt",
      reason: "cancelled",
      prompt: { kind: "text", message: "Name" },
      nonInteractiveReason: "ci",
    });
    expect(cancelled.detail).toEqual({
      kind: "prompt",
      reason: "cancelled",
      prompt: { kind: "text", message: "Name" },
    });
    expect("nonInteractiveReason" in cancelled.detail).toBe(false);

    const nonInteractive = new HackshError("non-interactive", {
      kind: "prompt",
      reason: "non-interactive",
      prompt: { kind: "text", message: "Name" },
      nonInteractiveReason: "stdin-not-tty",
    });
    expect(nonInteractive.detail).toEqual({
      kind: "prompt",
      reason: "non-interactive",
      prompt: { kind: "text", message: "Name" },
      nonInteractiveReason: "stdin-not-tty",
    });
  });
});

describe("summarizeError, summarizeErrors, and summarizeUnexpectedError", () => {
  it("summarizes all 9 HackshError kinds, plain Error, thrown values, and unexpected errors", () => {
    expect(summarizeAs(new HackshError("plain"), "error")).toMatchObject({
      kind: "error",
      name: "HackshError",
      message: "plain",
    });

    expect(
      summarizeAs(
        new HackshError("unknown", {
          kind: "usage",
          reason: "unknown-command",
          route: { commandPath: ["app"], token: "bad", candidates: ["ok"] },
        }),
        "usage",
      ),
    ).toMatchObject({
      kind: "usage",
      reason: "unknown-command",
      route: { commandPath: ["app"], token: "bad", candidates: ["ok"] },
    });

    const validationSummary = summarizeAs(
      new HackshError("invalid", {
        kind: "validation",
        reason: "invalid-arguments",
        route: { commandPath: ["app"] },
        issues: [
          {
            arg: "--token",
            message: "bad token",
            reason: "invalid-value",
            option: "token",
            config: { scope: "project", file: "/repo/app.json", keyPath: ["auth", "token"] },
            index: 1,
            zod: {
              code: "invalid_type",
              path: ["token"],
              message: "bad token",
              input: "super-secret-value",
              expected: "string",
            },
          },
        ],
      }),
      "validation",
    );
    expect(validationSummary).toMatchObject({
      kind: "validation",
      reason: "invalid-arguments",
      route: { commandPath: ["app"] },
      issues: [
        {
          arg: "--token",
          message: "bad token",
          reason: "invalid-value",
          option: "token",
          config: { scope: "project", file: "/repo/app.json", keyPath: ["auth", "token"] },
          index: 1,
        },
      ],
    });
    expect(JSON.stringify(validationSummary)).not.toContain("super-secret-value");

    const configSummary = summarizeAs(
      new HackshError(
        "parse failed",
        { kind: "config", reason: "parse", file: "app.json", line: 2, column: 4 },
        { cause: new SyntaxError("Unexpected token 'secret-key' in JSON") },
      ),
      "config",
    );
    expect(configSummary).toMatchObject({
      kind: "config",
      reason: "parse",
      file: "app.json",
      line: 2,
      column: 4,
    });
    expect(configSummary).not.toHaveProperty("cause");
    expect(JSON.stringify(configSummary)).not.toContain("secret-key");

    const execSummary = summarizeAs(
      new HackshError("git failed", { kind: "exec", result: sampleExecFailure }),
      "exec",
    );
    expect(execSummary).toMatchObject({
      kind: "exec",
      reason: "exit-code",
    });
    expect(execSummary).not.toHaveProperty("result");
    expect(JSON.stringify(execSummary)).not.toContain("secret stdout payload");
    expect(JSON.stringify(execSummary)).not.toContain("secret stderr payload");
    expect(JSON.stringify(execSummary)).not.toContain("--secret=top");
    expect(JSON.stringify(execSummary)).not.toContain("/private/repo");

    expect(
      summarizeAs(new HackshError("lint failed", { kind: "exit", exitCode: 3 }), "exit"),
    ).toMatchObject({
      kind: "exit",
      exitCode: 3,
      message: "lint failed",
    });

    const pipeWithoutIssues = summarizeAs(
      new HackshError("closed", { kind: "pipe", reason: "closed" }),
      "pipe",
    );
    expect(pipeWithoutIssues).toMatchObject({ kind: "pipe", reason: "closed" });
    expect(pipeWithoutIssues).not.toHaveProperty("issues");

    const rawPipeIssue = Object.assign(
      { message: "Expected string", path: ["items", 0, Symbol("k")], code: "invalid_type" },
      { secret: "do-not-copy" },
    ) as StdinIssue;
    const pipeWithIssues = summarizeAs(
      new HackshError("invalid", { kind: "pipe", reason: "invalid-value", issues: [rawPipeIssue] }),
      "pipe",
    );
    expect(pipeWithIssues.issues).toStrictEqual([
      { message: "Expected string", path: ["items", 0, "Symbol(k)"], code: "invalid_type" },
    ]);
    expect(pipeWithIssues.issues?.[0]).not.toBe(rawPipeIssue);
    expect(JSON.stringify(pipeWithIssues)).not.toContain("do-not-copy");

    const promptSummary = summarizeAs(
      new HackshError("cannot prompt", {
        kind: "prompt",
        reason: "non-interactive",
        prompt: { kind: "confirm", message: "Proceed?" },
        nonInteractiveReason: "stderr-not-tty",
      }),
      "prompt",
    );
    expect(promptSummary).toMatchObject({
      kind: "prompt",
      reason: "non-interactive",
      prompt: { kind: "confirm", message: "Proceed?" },
      nonInteractiveReason: "stderr-not-tty",
    });

    const stdinSummary = summarizeAs(
      new HackshError("invalid stdin", {
        kind: "stdin",
        reason: "invalid-value",
        line: 5,
        issues: [{ message: "Bad", path: ["a", Symbol("s")], code: "custom" }],
      }),
      "stdin",
    );
    expect(stdinSummary).toMatchObject({
      kind: "stdin",
      reason: "invalid-value",
      line: 5,
      issues: [{ message: "Bad", path: ["a", "Symbol(s)"], code: "custom" }],
    });

    expect(summarizeAs(new TypeError("plain error"), "error")).toMatchObject({
      kind: "error",
      name: "TypeError",
      message: "plain error",
    });

    expect(summarizeAs("raw thrown", "thrown")).toMatchObject({
      kind: "thrown",
      name: "NonErrorThrown",
      message: "raw thrown",
      value: "raw thrown",
    });

    expect(summarizeUnexpectedError(new RangeError("boom"))).toEqual({
      kind: "unexpected",
      name: "RangeError",
      message: "boom",
    });
    expect(summarizeUnexpectedError("raw")).toEqual({
      kind: "unexpected",
      name: "Error",
      message: "raw",
    });
  });

  it("preserves non-empty suggestions and omits empty ones on route and validation issues", () => {
    const routeSuggestions = ["deploy"];
    const usageWithSuggestions = summarizeAs(
      new HackshError("unknown", {
        kind: "usage",
        reason: "unknown-command",
        route: {
          commandPath: [],
          token: "deply",
          candidates: ["deploy"],
          suggestions: routeSuggestions,
        },
      }),
      "usage",
    );
    expect(usageWithSuggestions.route).toEqual({
      commandPath: [],
      token: "deply",
      candidates: ["deploy"],
      suggestions: ["deploy"],
    });
    expect(usageWithSuggestions.route?.suggestions).not.toBe(routeSuggestions);

    const usageWithEmptySuggestions = summarizeAs(
      new HackshError("unknown", {
        kind: "usage",
        reason: "unknown-command",
        route: { commandPath: [], token: "zzz", candidates: ["deploy"], suggestions: [] },
      }),
      "usage",
    );
    expect(usageWithEmptySuggestions.route).not.toHaveProperty("suggestions");

    const issueSuggestions = ["--output"];
    const validation = summarizeAs(
      new HackshError("invalid", {
        kind: "validation",
        reason: "invalid-arguments",
        issues: [
          {
            arg: "--ouptut",
            message: "unexpected argument",
            reason: "unexpected-argument",
            suggestions: issueSuggestions,
          },
          {
            arg: "--zzz",
            message: "unexpected argument",
            reason: "unexpected-argument",
            suggestions: [],
          },
        ],
      }),
      "validation",
    );
    expect(validation.issues[0]).toEqual({
      arg: "--ouptut",
      message: "unexpected argument",
      reason: "unexpected-argument",
      suggestions: ["--output"],
    });
    expect(validation.issues[0]?.suggestions).not.toBe(issueSuggestions);
    expect(validation.issues[1]).not.toHaveProperty("suggestions");
  });

  it("never copies detail into properties and protects nested causes, log properties, and cycles", () => {
    const execError = new HackshError("exec failed", { kind: "exec", result: sampleExecFailure });
    Object.defineProperty(execError, "detail", { value: { leaked: "nope" }, enumerable: true });
    Object.assign(execError, { extra: "keep" });
    const execSummary = summarizeAs(execError, "exec");
    expect(execSummary.properties).toEqual({ extra: "keep" });
    expect(JSON.stringify(execSummary)).not.toContain("leaked");

    const configError = new HackshError(
      "bad config",
      { kind: "config", reason: "parse", file: "cfg.json" },
      { cause: new Error("secret config line") },
    );
    const wrapped = new HackshError(
      "outer",
      { kind: "error" },
      { cause: { execError, configError } },
    );
    const wrappedSummary = summarizeError(wrapped);
    expect(JSON.stringify(wrappedSummary)).not.toContain("secret stdout payload");
    expect(JSON.stringify(wrappedSummary)).not.toContain("secret stderr payload");
    expect(JSON.stringify(wrappedSummary)).not.toContain("secret config line");

    const logProps = {
      nested: [execError],
      map: new Map<unknown, unknown>([["err", configError]]),
      set: new Set<unknown>([execError]),
    };
    const summarizedProps = summarizeErrors(logProps) as {
      nested: HackshErrorSummary[];
      map: Map<unknown, HackshErrorSummary>;
      set: Set<HackshErrorSummary>;
    };
    expect(summarizedProps.nested[0]).toMatchObject({ kind: "exec", reason: "exit-code" });
    expect(summarizedProps.map.get("err")).toMatchObject({ kind: "config", file: "cfg.json" });
    expect(summarizedProps.map.get("err")).not.toHaveProperty("cause");
    expect([...summarizedProps.set][0]).toMatchObject({ kind: "exec", reason: "exit-code" });
    expect(JSON.stringify(summarizedProps.nested)).not.toContain("secret stdout payload");

    // Circular cause
    const cyclic = new HackshError("cycle");
    Object.assign(cyclic, { cause: cyclic });
    const cyclicSummary = summarizeError(cyclic);
    expect(cyclicSummary.cause).toBe(cyclicSummary);

    // Circular prompt referencing the error and itself
    const cyclicPrompt: PromptErrorDetails & { self?: unknown; owner?: unknown } = {
      kind: "text",
      message: "Name",
    };
    cyclicPrompt.self = cyclicPrompt;
    const promptError = new HackshError("prompt cycle", {
      kind: "prompt",
      reason: "eof",
      prompt: cyclicPrompt,
    });
    cyclicPrompt.owner = promptError;
    const promptSummary = summarizeAs(promptError, "prompt");
    const summarizedPrompt = promptSummary.prompt as unknown as Record<string, unknown>;
    expect(summarizedPrompt.self).toBe(summarizedPrompt);
    expect(summarizedPrompt.owner).toBe(promptSummary);
  });
});

describe("type contracts", () => {
  it("enforces all 9 kinds, ErrorDetailOf, and HackshErrorSummary narrowing", () => {
    expectTypeOf<HackshErrorKind>().toEqualTypeOf<
      "error" | "usage" | "validation" | "config" | "exec" | "exit" | "pipe" | "prompt" | "stdin"
    >();
    expectTypeOf<HackshErrorSummaryKind>().toEqualTypeOf<
      HackshErrorKind | "thrown" | "unexpected"
    >();

    expectTypeOf<ErrorDetailOf<"error">>().toEqualTypeOf<{ kind: "error" }>();
    expectTypeOf<ErrorDetailOf<"exit">["exitCode"]>().toEqualTypeOf<number>();
    expectTypeOf<ErrorDetailOf<"exec">["result"]>().toEqualTypeOf<ExecFailure>();
    expectTypeOf<ErrorDetailOf<"validation">["issues"]>().toEqualTypeOf<
      readonly ValidationIssue[]
    >();

    type SummaryOf<K extends HackshErrorSummaryKind> = Extract<HackshErrorSummary, { kind: K }>;
    expectTypeOf<SummaryOf<"usage">["reason"]>().toEqualTypeOf<
      UsageErrorReason | (string & {}) | undefined
    >();
    expectTypeOf<SummaryOf<"usage">["route"]>().toEqualTypeOf<UsageErrorRoute | undefined>();
    expectTypeOf<SummaryOf<"validation">["issues"]>().toEqualTypeOf<
      readonly ValidationIssueSummary[]
    >();
    expectTypeOf<SummaryOf<"config">["reason"]>().toEqualTypeOf<ConfigErrorReason>();
    expectTypeOf<SummaryOf<"config">["file"]>().toEqualTypeOf<string>();
    expectTypeOf<SummaryOf<"exec">["reason"]>().toEqualTypeOf<ExecFailureReason>();
    expectTypeOf<SummaryOf<"exit">["exitCode"]>().toEqualTypeOf<number>();
    expectTypeOf<SummaryOf<"pipe">["reason"]>().toEqualTypeOf<PipeErrorReason>();
    expectTypeOf<SummaryOf<"pipe">["issues"]>().toEqualTypeOf<
      readonly StdinIssueSummary[] | undefined
    >();
    expectTypeOf<SummaryOf<"prompt">["reason"]>().toEqualTypeOf<PromptErrorReason>();
    expectTypeOf<SummaryOf<"prompt">["prompt"]>().toEqualTypeOf<PromptErrorDetails>();
    expectTypeOf<SummaryOf<"prompt">["nonInteractiveReason"]>().toEqualTypeOf<
      NonInteractiveReason | undefined
    >();
    expectTypeOf<SummaryOf<"stdin">["reason"]>().toEqualTypeOf<StdinErrorReason>();
    expectTypeOf<SummaryOf<"stdin">["issues"]>().toEqualTypeOf<
      readonly StdinIssueSummary[] | undefined
    >();
    expectTypeOf<SummaryOf<"thrown">["value"]>().toEqualTypeOf<unknown>();

    // Invalid detail combinations must fail type-checking:
    // @ts-expect-error exit requires exitCode
    const badExit: HackshErrorDetail = { kind: "exit" };
    // @ts-expect-error exec requires result
    const badExec: HackshErrorDetail = { kind: "exec", exitCode: 1 };
    // @ts-expect-error validation requires reason: "invalid-arguments"
    const badValidation: HackshErrorDetail = { kind: "validation", reason: "other", issues: [] };
    // @ts-expect-error legacy ErrorOptions is not a valid HackshErrorDetail
    const badLegacy: HackshErrorDetail = { cause: new Error("x") };
    void [badExit, badExec, badValidation, badLegacy];
  });
});
