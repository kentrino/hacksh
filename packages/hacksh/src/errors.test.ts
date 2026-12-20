import { describe, expect, expectTypeOf, it } from "vite-plus/test";
import { z } from "zod";
import { setUsageCommand, summarizeError, type HackshErrorSummaryKind } from "./errors.ts";
import {
  defineCommand,
  explainCommand,
  HackshError,
  parseArgs,
  runCommand,
  type ConfigErrorReason,
  type ConfigValueOrigin,
  type ErrorDetailOf,
  type ExecFailure,
  type ExecFailureReason,
  type HackshErrorDetail,
  type HackshErrorKind,
  type PipeErrorReason,
  type PromptErrorDetails,
  type PromptErrorReason,
  type StdinErrorReason,
  type StdinIssue,
  type StdinIssueSummary,
  type UsageErrorReason,
  type UsageErrorRoute,
  type ValidationIssue,
  type ValidationIssueReason,
  type ValidationIssueSummary,
  type ValueSource,
} from "./index.ts";
import { createPlainPrinter } from "@hacksh/plain-printer";
import type { HackshErrorSummary } from "./printer-api.ts";

const printer = { print: () => undefined };

function summarizeAs<K extends HackshErrorSummaryKind>(
  error: unknown,
  kind: K,
): Extract<HackshErrorSummary, { kind: K }> {
  const summary = summarizeError(error);
  expect(summary.kind).toBe(kind);
  return summary as Extract<HackshErrorSummary, { kind: K }>;
}

/** Run with `onError` and reject with the reported `HackshError`, so assertions can read it. */
async function reported(
  invoke: (onError: (error: HackshError) => void) => Promise<number>,
): Promise<number> {
  let reportedError: HackshError | undefined;
  const exitCode = await invoke((error) => {
    reportedError = error;
  });
  if (reportedError !== undefined) throw reportedError;
  return exitCode;
}

type ValidationError = HackshError & { detail: ErrorDetailOf<"validation"> };

async function rejection(invocation: Promise<unknown>): Promise<ValidationError> {
  try {
    await invocation;
  } catch (error) {
    expect(error).toBeInstanceOf(HackshError);
    expect((error as HackshError).detail.kind).toBe("validation");
    return error as ValidationError;
  }
  throw new Error("expected a validation error");
}

describe("structured error exports", () => {
  it("shares root error details with printer summaries", () => {
    expectTypeOf<Extract<HackshErrorSummary, { kind: "usage" }>["route"]>().toEqualTypeOf<
      UsageErrorRoute | undefined
    >();
    expectTypeOf<ErrorDetailOf<"usage">["route"]>().toEqualTypeOf<UsageErrorRoute | undefined>();
    expectTypeOf<ErrorDetailOf<"usage">["reason"]>().toEqualTypeOf<
      UsageErrorReason | (string & {}) | undefined
    >();
    expectTypeOf<ErrorDetailOf<"prompt">["reason"]>().toEqualTypeOf<PromptErrorReason>();
    expectTypeOf<
      Extract<HackshErrorSummary, { kind: "prompt" }>["prompt"]
    >().toEqualTypeOf<PromptErrorDetails>();
    expectTypeOf<ValidationIssue["config"]>().toEqualTypeOf<ConfigValueOrigin | undefined>();
    expectTypeOf<ValidationIssue["reason"]>().toEqualTypeOf<ValidationIssueReason>();
    expectTypeOf<ErrorDetailOf<"validation">["issues"]>().toEqualTypeOf<
      readonly ValidationIssue[]
    >();
    expectTypeOf<Extract<HackshErrorSummary, { kind: "validation" }>["issues"]>().toEqualTypeOf<
      readonly ValidationIssueSummary[]
    >();
    expectTypeOf<Extract<HackshErrorSummary, { kind: "stdin" }>["issues"]>().toEqualTypeOf<
      readonly StdinIssueSummary[] | undefined
    >();
    expectTypeOf<
      Extract<HackshErrorSummary, { kind: "pipe" }>["reason"]
    >().toEqualTypeOf<PipeErrorReason>();
    expectTypeOf<Extract<HackshErrorSummary, { kind: "pipe" }>["issues"]>().toEqualTypeOf<
      readonly StdinIssueSummary[] | undefined
    >();
    expectTypeOf<ConfigValueOrigin>().toEqualTypeOf<
      Omit<Extract<ValueSource, { kind: "config" }>, "kind">
    >();
    expectTypeOf<HackshErrorKind>().toEqualTypeOf<HackshErrorDetail["kind"]>();
    const promptReason = "cancelled" as const satisfies PromptErrorReason;
    const prompt = { kind: "text", message: "Name" } as const satisfies PromptErrorDetails;
    expect(promptReason).toBe("cancelled");
    expect(prompt.kind).toBe("text");
  });
});

describe("usage error reasons", () => {
  const leaf = defineCommand({
    args: z.object({ child: z.number() }),
    run: () => 0,
  });
  const mid = defineCommand({
    args: z.object({ token: z.string() }),
    subCommands: {
      leaf,
      secret: defineCommand({ hidden: true, run: () => 0 }),
    },
  });
  const root = defineCommand({
    name: "tool",
    args: z.object({ verbose: z.boolean().default(false) }),
    subCommands: {
      mid,
      hidden: defineCommand({ hidden: true, run: () => 0 }),
    },
    run: () => 0,
  });

  it("reports an unknown command with its path, token, and visible candidates", async () => {
    await expect(
      reported((onError) => runCommand(root, ["nope"], { printer, onError })),
    ).rejects.toMatchObject({
      detail: {
        kind: "usage",
        reason: "unknown-command",
        route: { commandPath: [], token: "nope", candidates: ["mid"] },
      },
    });
    await expect(
      reported((onError) => runCommand(root, ["mid", "nope"], { printer, onError })),
    ).rejects.toMatchObject({
      detail: {
        kind: "usage",
        reason: "unknown-command",
        route: { commandPath: ["mid"], token: "nope", candidates: ["leaf"] },
      },
    });
  });

  it("reports a missing command with visible candidates and no token", async () => {
    const open = defineCommand({
      name: "command",
      subCommands: {
        leaf: defineCommand({ run: () => 0 }),
        secret: defineCommand({ hidden: true, run: () => 0 }),
      },
    });
    const error = await reported((onError) =>
      runCommand(defineCommand({ name: "command", subCommands: { open } }), ["open"], {
        printer,
        onError,
      }),
    ).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(HackshError);
    expect(error).toMatchObject({
      detail: {
        kind: "usage",
        reason: "missing-command",
        route: { commandPath: ["open"], candidates: ["leaf"] },
      },
    });
    const detail = (error as HackshError).detail;
    expect(detail.kind === "usage" ? detail.route : undefined).not.toHaveProperty("token");

    await expect(
      reported((onError) => runCommand(open, [], { printer, onError })),
    ).rejects.toMatchObject({
      detail: {
        kind: "usage",
        reason: "missing-command",
        route: { commandPath: [], candidates: ["leaf"] },
      },
    });
  });

  it("uses the failing segment path for parent and leaf validation", async () => {
    const parent = await rejection(
      reported((onError) => runCommand(root, ["--verbose=maybe", "mid"], { printer, onError })),
    );
    expect(parent.detail.reason).toBe("invalid-arguments");
    expect(parent.detail.route).toEqual({ commandPath: [] });
    expect(parent.detail.issues[0]).toMatchObject({
      reason: "invalid-boolean",
      option: "verbose",
      arg: "--verbose",
    });

    const middle = await rejection(
      reported((onError) => runCommand(root, ["mid", "leaf"], { printer, onError })),
    );
    expect(middle.detail.route).toEqual({ commandPath: ["mid"] });
    expect(middle.detail.issues[0]).toMatchObject({
      reason: "missing-argument",
      option: "token",
      arg: "--token",
    });

    const nested = await rejection(
      reported((onError) =>
        runCommand(root, ["mid", "--token", "t", "leaf", "--child", "nope"], { printer, onError }),
      ),
    );
    expect(nested.detail.route).toEqual({ commandPath: ["mid", "leaf"] });
    expect(nested.detail.issues[0]).toMatchObject({ reason: "invalid-value", option: "child" });
  });
});

describe("validation issue reasons", () => {
  const flags = defineCommand({
    name: "tool",
    args: z.object({
      dryRun: z.boolean().default(false).meta({ env: "DRY_RUN" }),
      port: z.number().optional().meta({ env: "PORT" }),
    }),
    run: () => 0,
  });

  it("reports the adopted config layer and array element in parse errors and their summaries", async () => {
    const command = defineCommand({
      args: z.object({ tag: z.array(z.string().min(2)).meta({ config: "filters.tags" }) }),
    });
    const config = {
      layers: [
        { scope: "project", file: "/project/tool.json", data: { filters: { tags: ["ok", "x"] } } },
        { scope: "user", file: "/home/tool.json", data: { filters: { tags: ["valid"] } } },
      ],
    } as const;
    const expected = {
      arg: "/project/tool.json:filters.tags",
      option: "tag",
      reason: "invalid-value",
      config: { scope: "project", file: "/project/tool.json", keyPath: ["filters", "tags"] },
      index: 2,
    };

    const fromConfig = await rejection(parseArgs(command, [], { config }));
    expect(fromConfig.detail.issues[0]).toMatchObject(expected);
    expect(summarizeAs(fromConfig, "validation").issues?.[0]).toMatchObject(expected);

    const fromCli = await rejection(parseArgs(command, ["--tag", "ok", "--tag", "x"], { config }));
    const cliIssue = summarizeAs(fromCli, "validation").issues?.[0];
    expect(cliIssue).toMatchObject({
      arg: "--tag (2nd value)",
      option: "tag",
      index: 2,
    });
    expect(cliIssue).not.toHaveProperty("config");
  });

  it("classifies parser failures and keeps option, env, and clamped positional targets", async () => {
    const missingValue = await rejection(
      reported((onError) => runCommand(flags, ["--port"], { printer, env: {}, onError })),
    );
    expect(missingValue.detail.issues[0]).toMatchObject({
      reason: "missing-value",
      option: "port",
      arg: "--port",
    });

    const unexpectedValue = await rejection(
      reported((onError) =>
        runCommand(flags, ["--no-dry-run=secret"], { printer, env: {}, onError }),
      ),
    );
    expect(unexpectedValue.detail.issues[0]).toMatchObject({
      reason: "unexpected-value",
      option: "dry-run",
      arg: "--no-dry-run",
    });
    expect(JSON.stringify(unexpectedValue.detail.issues)).not.toContain("secret");

    const invalidBoolean = await rejection(
      reported((onError) => runCommand(flags, ["--dry-run=maybe"], { printer, env: {}, onError })),
    );
    expect(invalidBoolean.detail.issues[0]).toMatchObject({
      reason: "invalid-boolean",
      option: "dry-run",
      arg: "--dry-run",
    });

    const fromEnv = await rejection(
      reported((onError) => runCommand(flags, [], { printer, env: { DRY_RUN: "maybe" }, onError })),
    );
    expect(fromEnv.detail.issues[0]).toMatchObject({
      reason: "invalid-boolean",
      option: "dry-run",
      env: "DRY_RUN",
      arg: "DRY_RUN",
    });

    const schemaEnv = await rejection(
      reported((onError) => runCommand(flags, [], { printer, env: { PORT: "nope" }, onError })),
    );
    expect(schemaEnv.detail.issues[0]).toMatchObject({
      reason: "invalid-value",
      option: "port",
      env: "PORT",
      arg: "PORT",
      zod: { code: "invalid_type" },
    });
    expect(summarizeAs(schemaEnv, "validation").issues?.[0]).toMatchObject({
      reason: "invalid-value",
      option: "port",
      env: "PORT",
    });
    expect(JSON.stringify(summarizeError(schemaEnv))).not.toContain("nope");

    const fixed = defineCommand({
      name: "command",
      args: z.object({ positionals: z.tuple([z.string().meta({ title: "SRC" })]) }),
      run: () => 0,
    });
    const unexpected = await rejection(
      reported((onError) =>
        runCommand(fixed, ["src", "--token=secret", "overflow"], { printer, onError }),
      ),
    );
    expect(unexpected.detail.issues).toMatchObject([
      { reason: "unexpected-argument", arg: "--token" },
      { reason: "unexpected-argument", arg: "overflow" },
    ]);
    expect(unexpected.message).not.toContain("secret");

    const variadicCommand = defineCommand({
      name: "command",
      args: z.object({
        positionals: z.tuple(
          [z.string().meta({ title: "SRC" })],
          z.string().regex(/^ok$/).meta({ title: "FILE" }),
        ),
      }),
      run: () => 0,
    });
    const variadic = await rejection(
      reported((onError) =>
        runCommand(variadicCommand, ["src", "bad", "also"], { printer, onError }),
      ),
    );
    expect(variadic.detail.issues).toMatchObject([
      { reason: "invalid-value", positional: 2, arg: "<FILE...>" },
      { reason: "invalid-value", positional: 2, arg: "<FILE...>" },
    ]);
    expect(variadic.detail.issues.map((issue) => issue.zod?.path)).toEqual([
      ["positionals", 1],
      ["positionals", 2],
    ]);
    expect(summarizeAs(variadic, "validation").issues?.[0]).not.toHaveProperty("index");
  });

  it("treats an absent invalid_type index as a missing positional", async () => {
    const required = defineCommand({
      args: z.object({
        positionals: z.tuple([z.string().meta({ title: "NAME" })], z.string()),
      }),
    });
    const error = await rejection(parseArgs(required, []).then(() => undefined));
    expect(error.detail.route).toBeUndefined();
    expect(error.detail.reason).toBe("invalid-arguments");
    expect(error.detail.issues[0]).toMatchObject({
      reason: "missing-argument",
      positional: 1,
      arg: "<NAME>",
    });
  });

  it("reports an omitted option as missing even when Zod does not use invalid_type", async () => {
    const omitted = async (schema: z.ZodType) =>
      rejection(
        parseArgs(defineCommand({ args: z.object({ mode: schema }) }), []).then(() => undefined),
      );

    const enumOption = await omitted(z.enum(["a", "b"]));
    expect(enumOption.detail.issues[0]).toMatchObject({
      reason: "missing-argument",
      option: "mode",
      arg: "--mode",
    });
    const literal = await omitted(z.literal("a"));
    expect(literal.detail.issues[0]).toMatchObject({
      reason: "missing-argument",
      option: "mode",
      arg: "--mode",
    });
    const union = await omitted(z.union([z.string(), z.number()]));
    expect(union.detail.issues[0]).toMatchObject({
      reason: "missing-argument",
      option: "mode",
      arg: "--mode",
    });

    const present = await rejection(
      parseArgs(defineCommand({ args: z.object({ mode: z.enum(["a", "b"]) }) }), [
        "--mode",
        "c",
      ]).then(() => undefined),
    );
    expect(present.detail.issues[0]).toMatchObject({
      reason: "invalid-value",
      option: "mode",
      arg: "--mode",
    });
  });

  it("reports each absent fixed-tuple slot as a missing positional", async () => {
    const pair = defineCommand({
      args: z.object({
        positionals: z.tuple([
          z.string().meta({ title: "SRC" }),
          z.string().meta({ title: "DST" }),
        ]),
      }),
    });
    const one = await rejection(parseArgs(pair, ["a"]).then(() => undefined));
    expect(one.detail.issues).toMatchObject([
      { reason: "missing-argument", positional: 2, arg: "<DST>" },
    ]);
    const none = await rejection(parseArgs(pair, []).then(() => undefined));
    expect(none.detail.issues).toMatchObject([
      { reason: "missing-argument", positional: 1, arg: "<SRC>" },
      { reason: "missing-argument", positional: 2, arg: "<DST>" },
    ]);

    const single = defineCommand({
      args: z.object({ positionals: z.tuple([z.string().meta({ title: "SRC" })]) }),
    });
    const empty = await rejection(parseArgs(single, []).then(() => undefined));
    expect(empty.detail.issues).toMatchObject([
      { reason: "missing-argument", positional: 1, arg: "<SRC>" },
    ]);

    const optionalTail = defineCommand({
      args: z.object({
        positionals: z.tuple([
          z.string().meta({ title: "SRC" }),
          z.string().meta({ title: "DST" }).optional(),
        ]),
      }),
    });
    const requiredOnly = await rejection(parseArgs(optionalTail, []).then(() => undefined));
    expect(requiredOnly.detail.issues).toMatchObject([
      { reason: "missing-argument", positional: 1, arg: "<SRC>" },
    ]);

    const enumSlot = defineCommand({
      args: z.object({
        positionals: z.tuple([z.enum(["a", "b"]).meta({ title: "MODE" })], z.string()),
      }),
    });
    const missingEnum = await rejection(parseArgs(enumSlot, []).then(() => undefined));
    expect(missingEnum.detail.issues[0]).toMatchObject({
      reason: "missing-argument",
      positional: 1,
      arg: "<MODE>",
    });
    const badEnum = await rejection(parseArgs(enumSlot, ["nope"]).then(() => undefined));
    expect(badEnum.detail.issues[0]).toMatchObject({
      reason: "invalid-value",
      positional: 1,
      arg: "<MODE>",
    });
  });

  it("uses the same validation issues for parsing, explanation, and summaries", async () => {
    const command = defineCommand({
      name: "tool",
      args: z.object({
        positionals: z.tuple([
          z.string().meta({ title: "SRC" }),
          z.enum(["dev", "prod"], { error: "choose dev or prod" }).meta({ title: "MODE" }),
        ]),
      }),
    });
    const argv = ["src", "bad"];
    const error = await rejection(parseArgs(command, argv, { env: {} }));
    const explanation = await explainCommand(command, argv, { env: {} });
    const stableIssue = {
      reason: "invalid-value",
      arg: "<MODE>",
      message: "choose dev or prod",
      positional: 2,
    };
    expect(error.detail.issues).toStrictEqual([
      {
        ...stableIssue,
        zod: expect.objectContaining({ code: "invalid_value", path: ["positionals", 1] }),
      },
    ]);
    expect(explanation.issues).toStrictEqual(error.detail.issues);
    expect(explanation.segments[0]?.values.find((value) => value.name === "MODE")?.source).toEqual({
      kind: "positional",
      position: 2,
    });
    expect(summarizeAs(error, "validation").issues).toStrictEqual([stableIssue]);
    expect(error.message).toBe("Invalid arguments:\n  <MODE>: choose dev or prod");

    const unknownArgv = ["src", "dev", "--unknown"];
    const cliError = await rejection(parseArgs(command, unknownArgv, { env: {} }));
    const cliExplanation = await explainCommand(command, unknownArgv, { env: {} });
    expect(cliError.detail.issues).toStrictEqual([
      { reason: "unexpected-argument", arg: "--unknown", message: "unexpected argument" },
    ]);
    expect(cliExplanation.issues).toStrictEqual(cliError.detail.issues);
    expect(summarizeAs(cliError, "validation").issues).toStrictEqual(cliError.detail.issues);
  });

  it("keeps an unknown long option value out of the issue and in allowUnknownArgs", async () => {
    const permissive = defineCommand({
      name: "command",
      allowUnknownArgs: true,
      run: ({ rawArgs }) => {
        expect(rawArgs.unknown).toEqual(["--token=secret"]);
        return 0;
      },
    });
    await expect(runCommand(permissive, ["--token=secret"], { printer })).resolves.toBe(0);
  });
});

describe("error constructors", () => {
  const cause = new Error("root");

  it("keeps the unified HackshError constructor signature", () => {
    expectTypeOf<typeof HackshError>().constructorParameters.toEqualTypeOf<
      [string?, HackshErrorDetail?, ErrorOptions?]
    >();
  });

  it("preserves the base error message and cause", () => {
    const error = new HackshError("failed", undefined, { cause });
    expect(error.message).toBe("failed");
    expect(error.detail).toEqual({ kind: "error" });
    expect(error.cause).toBe(cause);
  });

  it("keeps usage details optional", () => {
    const bare = new HackshError("usage", { kind: "usage" });
    expect(bare.detail).toEqual({ kind: "usage" });
  });

  it("preserves usage metadata and the cause", () => {
    const error = new HackshError(
      "usage",
      {
        kind: "usage",
        reason: "app-specific",
        route: { commandPath: ["tool"], token: "unknown", candidates: ["known"] },
      },
      { cause },
    );
    expect(error.message).toBe("usage");
    expect(error.cause).toBe(cause);
    expect(error.detail).toEqual({
      kind: "usage",
      reason: "app-specific",
      route: { commandPath: ["tool"], token: "unknown", candidates: ["known"] },
    });
  });

  it("preserves the supplied validation message, issues, and route", () => {
    const issues: readonly ValidationIssue[] = [
      { arg: "--count", message: "bad", reason: "invalid-value" },
    ];
    const error = new HackshError(
      "Check your input",
      {
        kind: "validation",
        reason: "invalid-arguments",
        route: { commandPath: ["tool"] },
        issues,
      },
      { cause },
    );
    expect(error.message).toBe("Check your input");
    expect(error.cause).toBe(cause);
    expect(error.detail).toEqual({
      kind: "validation",
      reason: "invalid-arguments",
      route: { commandPath: ["tool"] },
      issues,
    });
  });

  it("exposes the exec result without putting it in summaries", () => {
    const result: ExecFailure = {
      status: "failed",
      reason: "exit-code",
      exitCode: 1,
      command: { file: "git", args: ["status"], cwd: undefined },
      stdout: "child output",
      stderr: "",
    };
    const error = new HackshError("Command failed", { kind: "exec", result }, { cause });
    expect(error.message).toBe("Command failed");
    expect(error.cause).toBe(cause);
    expect(error.detail).toEqual({ kind: "exec", result });
    expect(Object.keys(error)).not.toContain("detail");
    expect(JSON.stringify(summarizeError(error))).not.toContain("child output");
  });

  it("preserves stdin issues, line, and cause", () => {
    const issues: readonly StdinIssue[] = [{ message: "Expected a number", path: ["count"] }];
    const error = new HackshError(
      "Invalid input",
      { kind: "stdin", reason: "invalid-value", line: 2, issues },
      { cause },
    );
    expect(error.message).toBe("Invalid input");
    expect(error.cause).toBe(cause);
    expect(error.detail).toEqual({ kind: "stdin", reason: "invalid-value", line: 2, issues });
  });

  it("preserves pipe reason, issues, and cause", () => {
    const issues: readonly StdinIssue[] = [{ message: "Expected a number", path: ["count"] }];
    const error = new HackshError(
      "Invalid value",
      { kind: "pipe", reason: "invalid-value", issues },
      { cause },
    );
    expect(error).toBeInstanceOf(HackshError);
    expect(error.message).toBe("Invalid value");
    expect(error.cause).toBe(cause);
    expect(error.detail).toEqual({ kind: "pipe", reason: "invalid-value", issues });
    expect(new HackshError("Closed", { kind: "pipe", reason: "closed" }).detail).toEqual({
      kind: "pipe",
      reason: "closed",
    });
  });

  it("summarizes a pipe error as kind pipe with its reason and issues", () => {
    const summary = summarizeAs(
      new HackshError(
        "Invalid value",
        {
          kind: "pipe",
          reason: "invalid-value",
          issues: [{ message: "Expected a number", path: ["count", Symbol("s")], code: "custom" }],
        },
        { cause },
      ),
      "pipe",
    );
    expect(summary).toMatchObject({
      kind: "pipe",
      name: "HackshError",
      message: "Invalid value",
      reason: "invalid-value",
      issues: [{ message: "Expected a number", path: ["count", "Symbol(s)"], code: "custom" }],
    });
    expect(summary.cause).toBeDefined();
    expect(summary.properties).toBeUndefined();
  });

  it("preserves prompt details and cause", () => {
    const prompt = { kind: "text", message: "Name" } as const;
    const error = new HackshError(
      "Stopped",
      { kind: "prompt", reason: "cancelled", prompt },
      { cause },
    );
    expect(error.message).toBe("Stopped");
    expect(error.cause).toBe(cause);
    expect(error.detail).toEqual({ kind: "prompt", reason: "cancelled", prompt });
  });

  it("preserves the config file, location, and cause without summarizing the cause", () => {
    const error = new HackshError(
      "Invalid config file",
      { kind: "config", file: "tool.config.json", reason: "parse", line: 2, column: 3 },
      { cause },
    );
    expect(error.message).toBe("Invalid config file");
    expect(error.cause).toBe(cause);
    expect(error.detail).toEqual({
      kind: "config",
      file: "tool.config.json",
      reason: "parse",
      line: 2,
      column: 3,
    });
    expect(summarizeError(error)).not.toHaveProperty("cause");
  });

  it("preserves exit code, optional message, and cause", () => {
    const silent = new HackshError("", { kind: "exit", exitCode: 0 });
    expect(silent.detail).toEqual({ kind: "exit", exitCode: 0 });
    expect(silent.message).toBe("");
    const error = new HackshError("stopped", { kind: "exit", exitCode: 2 }, { cause });
    expect(error.detail).toEqual({ kind: "exit", exitCode: 2 });
    expect(error.message).toBe("stopped");
    expect(error.cause).toBe(cause);
  });
});

describe("error summaries", () => {
  const command = defineCommand({ name: "tool" });

  it("preserves structured stdin issues and serializes symbol path segments", () => {
    const error = new HackshError("Invalid input", {
      kind: "stdin",
      reason: "invalid-value",
      line: 2,
      issues: [
        { message: "Invalid item", path: ["items.list", 0, Symbol("key")], code: "invalid_type" },
        { message: "Missing path" },
        { message: "Empty path", path: [], code: "custom" },
      ],
    });

    const summary = summarizeAs(error, "stdin");
    expect(summary).toMatchObject({ kind: "stdin", reason: "invalid-value", line: 2 });
    const issues = [
      { message: "Invalid item", path: ["items.list", 0, "Symbol(key)"], code: "invalid_type" },
      { message: "Missing path" },
      { message: "Empty path", path: [], code: "custom" },
    ];
    expect(summary.issues).toStrictEqual(issues);
    expect(JSON.parse(JSON.stringify(summary))).toMatchObject({ issues });
  });

  it("promotes prompt reason and prompt, and leaves the same names on other errors", () => {
    const prompt = new HackshError("stopped", {
      kind: "prompt",
      reason: "cancelled",
      prompt: { kind: "text", message: "Name", choices: ["a"] },
    });
    const promptSummary = summarizeAs(prompt, "prompt");
    expect(promptSummary.reason).toBe("cancelled");
    expect(promptSummary.prompt).toEqual({ kind: "text", message: "Name", choices: ["a"] });
    expect(promptSummary.properties).toBeUndefined();

    const usage = setUsageCommand(
      new HackshError("missing", {
        kind: "usage",
        reason: "missing-command",
        route: { commandPath: [], candidates: ["migrate"] },
      }),
      command,
    );
    Object.assign(usage, { prompt: { kind: "text", message: "Name" }, note: "keep" });
    expect(summarizeError(usage)).toMatchObject({
      reason: "missing-command",
      route: { commandPath: [], candidates: ["migrate"] },
      properties: { prompt: { kind: "text", message: "Name" }, note: "keep" },
    });

    const app = Object.assign(new Error("boom"), {
      reason: "app",
      input: "secret-input",
      route: { commandPath: [] },
      prompt: { kind: "text" },
    });
    const appSummary = summarizeError(app);
    expect(appSummary).not.toHaveProperty("reason");
    expect(appSummary).not.toHaveProperty("route");
    expect(appSummary).not.toHaveProperty("prompt");
    expect(appSummary.properties).toMatchObject({
      reason: "app",
      input: "secret-input",
      route: { commandPath: [] },
      prompt: { kind: "text" },
    });

    const wrapped = new HackshError("wrap", undefined, { cause: app });
    const cause = summarizeError(wrapped).cause as {
      properties: { reason: string; input: string };
    };
    expect(cause).not.toHaveProperty("reason");
    expect(cause.properties).toMatchObject({ reason: "app", input: "secret-input" });
  });

  it("summarizes exec failures with the result reason only", () => {
    const result: ExecFailure = {
      status: "failed",
      reason: "exit-code",
      exitCode: 3,
      command: { file: "git", args: ["status"], cwd: undefined },
      stdout: "child output",
      stderr: "child error",
    };
    const error = Object.assign(new HackshError("Command failed", { kind: "exec", result }), {
      exitCode: 9,
    });
    const summary = summarizeAs(error, "exec");
    expect(summary).toMatchObject({
      kind: "exec",
      reason: "exit-code",
      properties: { exitCode: 9 },
    });
    expect(summary).not.toHaveProperty("result");
    expect(JSON.stringify(summary)).not.toContain("child");
  });

  it("moves the exit code to the top level and leaves it on other errors", () => {
    const summary = summarizeAs(
      new HackshError("lint failed", { kind: "exit", exitCode: 4 }),
      "exit",
    );
    expect(summary).toMatchObject({ kind: "exit", exitCode: 4, message: "lint failed" });
    expect(summary).not.toHaveProperty("properties");

    const app = summarizeError(Object.assign(new HackshError("app"), { exitCode: 5, reason: "x" }));
    expect(app).toMatchObject({ kind: "error", properties: { exitCode: 5, reason: "x" } });
    expect(app).not.toHaveProperty("exitCode");
    expect(app).not.toHaveProperty("reason");
  });

  it("maps each error detail kind to its summary kind", () => {
    const cases: [unknown, HackshErrorSummaryKind][] = [
      [new HackshError("s", { kind: "stdin", reason: "empty" }), "stdin"],
      [
        setUsageCommand(
          new HackshError("v", { kind: "validation", reason: "invalid-arguments", issues: [] }),
          command,
        ),
        "validation",
      ],
      [new HackshError("u", { kind: "usage" }), "usage"],
      [new HackshError("c", { kind: "config", file: "f.json", reason: "read" }), "config"],
      [
        new HackshError("p", {
          kind: "prompt",
          reason: "eof",
          prompt: { kind: "text", message: "Name" },
        }),
        "prompt",
      ],
      [new HackshError("", { kind: "exit", exitCode: 1 }), "exit"],
      [new HackshError("p", { kind: "pipe", reason: "duplicate" }), "pipe"],
      [new HackshError("h"), "error"],
      [new TypeError("t"), "error"],
      ["thrown", "thrown"],
    ];
    for (const [error, kind] of cases) expect(summarizeError(error).kind).toBe(kind);
  });

  it("exposes required fields after narrowing on kind", () => {
    type Summary<K extends HackshErrorSummaryKind> = Extract<HackshErrorSummary, { kind: K }>;
    expectTypeOf<Summary<"prompt">["prompt"]>().toEqualTypeOf<PromptErrorDetails>();
    expectTypeOf<Summary<"prompt">["reason"]>().toEqualTypeOf<PromptErrorReason>();
    expectTypeOf<Summary<"config">["file"]>().toEqualTypeOf<string>();
    expectTypeOf<Summary<"config">["reason"]>().toEqualTypeOf<ConfigErrorReason>();
    expectTypeOf<Summary<"stdin">["reason"]>().toEqualTypeOf<StdinErrorReason>();
    expectTypeOf<Summary<"pipe">["reason"]>().toEqualTypeOf<PipeErrorReason>();
    expectTypeOf<Summary<"validation">["reason"]>().toEqualTypeOf<"invalid-arguments">();
    expectTypeOf<Summary<"usage">["reason"]>().toEqualTypeOf<
      UsageErrorReason | (string & {}) | undefined
    >();
    expectTypeOf<Summary<"exec">["reason"]>().toEqualTypeOf<ExecFailureReason>();
    expectTypeOf<Summary<"exit">["exitCode"]>().toEqualTypeOf<number>();
    expectTypeOf<Summary<"thrown">["value"]>().toEqualTypeOf<unknown>();

    const seen: unknown[] = [];
    const inspect = (summary: HackshErrorSummary): void => {
      if (summary.kind === "prompt") seen.push(summary.prompt.kind, summary.reason);
      if (summary.kind === "exec") seen.push(summary.reason);
      if (summary.kind === "exit") seen.push(summary.exitCode);
      if (summary.kind === "config") seen.push(summary.file);
      if (summary.kind === "pipe") seen.push(summary.reason);
      // @ts-expect-error exitCode exists only on the exit kind
      void summary.exitCode;
    };
    inspect(
      summarizeError(
        new HackshError("p", {
          kind: "prompt",
          reason: "eof",
          prompt: { kind: "text", message: "Name" },
        }),
      ),
    );
    inspect(summarizeError(new HackshError("", { kind: "exit", exitCode: 2 })));
    inspect(
      summarizeError(new HackshError("c", { kind: "config", file: "f.json", reason: "parse" })),
    );
    inspect(summarizeError(new HackshError("p", { kind: "pipe", reason: "missing" })));
    expect(seen).toEqual(["text", "eof", 2, "f.json", "missing"]);
  });

  it("excludes Zod metadata and input values from issue summaries", () => {
    const error = setUsageCommand(
      new HackshError("Invalid token", {
        kind: "validation",
        reason: "invalid-arguments",
        issues: [
          {
            arg: "--token",
            message: "bad",
            reason: "invalid-value",
            option: "token",
            zod: {
              code: "invalid_type",
              path: ["token"],
              message: "bad",
              input: "top-secret",
              expected: "string",
            },
          },
        ],
      }),
      command,
    );
    const summary = summarizeAs(error, "validation");
    expect(summary.issues).toStrictEqual([
      { reason: "invalid-value", arg: "--token", message: "bad", option: "token" },
    ]);
    expect(JSON.stringify(summary)).not.toContain("top-secret");
  });
});

describe("pretty error details", () => {
  it("prints promoted reason, usage, pipe, and prompt without dropping the message", () => {
    const stderr: string[] = [];
    const pretty = createPlainPrinter({
      color: false,
      symbols: "unicode",
      stdout: { write: () => undefined },
      stderr: { write: (value) => void stderr.push(String(value)) },
    });
    const command = defineCommand({ name: "tool", subCommands: { migrate: defineCommand({}) } });
    const usage = setUsageCommand(
      new HackshError("Unknown command `nope`", {
        kind: "usage",
        reason: "unknown-command",
        route: { commandPath: [], token: "nope", candidates: ["migrate"] },
      }),
      command,
    );
    void pretty.print({ type: "error", error: summarizeError(usage) });
    const prompt = new HackshError(
      "Cannot request select input in non-interactive mode: Environment",
      {
        kind: "prompt",
        reason: "non-interactive",
        prompt: { kind: "select", message: "Environment", choices: ["staging"] },
      },
    );
    void pretty.print({ type: "error", error: summarizeError(prompt) });
    const exec = new HackshError("Command failed: git", {
      kind: "exec",
      result: {
        status: "failed",
        reason: "timeout",
        command: { file: "git", args: [], cwd: undefined },
        stdout: "",
        stderr: "",
      },
    });
    void pretty.print({ type: "error", error: summarizeError(exec) });
    const pipe = new HackshError("Emitted value does not match the output schema", {
      kind: "pipe",
      reason: "invalid-value",
      issues: [{ path: ["status"], message: "Expected string" }],
    });
    void pretty.print({ type: "error", error: summarizeError(pipe) });
    void pretty.print({
      type: "error",
      error: summarizeError(new HackshError("stopped", { kind: "exit", exitCode: 3 })),
    });
    const text = stderr.join("\n");
    expect(text).toContain("■  Unknown command `nope`");
    expect(text).toContain("reason: unknown-command");
    expect(text).toContain("token: 'nope'");
    expect(text).toContain("migrate");
    expect(text).toContain("reason: non-interactive");
    expect(text).toContain("Environment");
    expect(text).toContain("staging");
    expect(text).toContain("reason: timeout");
    expect(text).toContain("reason: invalid-value");
    expect(text).toContain("status: Expected string");
    expect(text).toContain("exitCode: 3");
  });
});
