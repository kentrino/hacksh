import { describe, expect, it, vi } from "vite-plus/test";
import { z } from "zod";
import * as mini from "zod/mini";
import {
  defineCommand,
  explainCommand,
  parseArgs,
  renderUsage,
  runCommand,
  HackshError,
} from "./index.ts";
import type { LoadedConfig } from "@hacksh/config";
import type { PrintEvent, Printer } from "./printer-api.ts";

function deployTree(capture: (args: object) => void = () => undefined) {
  const deploy = defineCommand({
    args: z.object({
      target: z.string(),
      dryRun: z.boolean().default(false),
      token: z.string().meta({ env: "GITHUB_TOKEN" }),
      debug: z.boolean().optional().meta({ env: false }),
    }),
    run: ({ args }) => {
      capture(args);
    },
  });
  return defineCommand({
    name: "my-cli",
    args: z.object({ verbose: z.boolean().default(false) }),
    subCommands: { deploy },
    run: ({ args }) => {
      capture(args);
    },
  });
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

async function validationIssues(invocation: Promise<unknown>) {
  const error = await invocation.then(
    () => undefined,
    (reason: unknown) => reason,
  );
  expect(error).toBeInstanceOf(HackshError);
  const detail = (error as HackshError).detail;
  expect(detail.kind).toBe("validation");
  if (detail.kind !== "validation") throw new Error("Expected validation detail");
  return detail.issues.map(({ arg, message }) => ({ arg, message }));
}

describe("environment-backed options", () => {
  const base = { MY_CLI_DEPLOY_TARGET: "prod", GITHUB_TOKEN: "t" };

  it("reads options from command-path names and explicit names", async () => {
    const capture = vi.fn();
    await runCommand(deployTree(capture), ["deploy"], { env: base });
    expect(capture).toHaveBeenCalledWith({
      target: "prod",
      token: "t",
      dryRun: false,
    });
  });

  it("prefers CLI arguments, including explicit negation, over the environment", async () => {
    const env = { ...base, MY_CLI_DEPLOY_DRY_RUN: "true" };
    const capture = vi.fn();
    const root = deployTree(capture);
    await runCommand(root, ["deploy", "--target=stg", "--no-dry-run"], { env });
    expect(capture).toHaveBeenLastCalledWith(
      expect.objectContaining({ target: "stg", dryRun: false }),
    );
    await runCommand(root, ["deploy"], { env });
    expect(capture).toHaveBeenLastCalledWith(expect.objectContaining({ dryRun: true }));
  });

  it("keeps a command-line boolean when the environment value is not true or false", async () => {
    const capture = vi.fn();
    await runCommand(deployTree(capture), ["deploy", "--dry-run"], {
      env: { ...base, MY_CLI_DEPLOY_DRY_RUN: "maybe" },
    });
    expect(capture).toHaveBeenLastCalledWith(expect.objectContaining({ dryRun: true }));
    await runCommand(deployTree(capture), ["deploy", "--no-dry-run"], {
      env: { ...base, MY_CLI_DEPLOY_DRY_RUN: "yes" },
    });
    expect(capture).toHaveBeenLastCalledWith(expect.objectContaining({ dryRun: false }));

    const command = defineCommand({
      name: "app",
      args: z.object({ verbose: z.boolean().default(false) }),
    });
    await expect(
      parseArgs(command, ["--verbose"], { env: { APP_VERBOSE: "maybe" } }),
    ).resolves.toMatchObject({ args: { verbose: true } });
    await expect(
      parseArgs(command, ["--no-verbose"], { env: { APP_VERBOSE: "yes" } }),
    ).resolves.toMatchObject({ args: { verbose: false } });
  });

  it("ignores replaced and disabled automatic names", async () => {
    const env = {
      MY_CLI_DEPLOY_TARGET: "prod",
      MY_CLI_DEPLOY_TOKEN: "auto",
      MY_CLI_DEPLOY_DEBUG: "true",
      GITHUB_TOKEN: "explicit",
    };
    const capture = vi.fn();
    await runCommand(deployTree(capture), ["deploy"], { env });
    expect(capture).toHaveBeenCalledWith({ target: "prod", token: "explicit", dryRun: false });
  });

  it("validates parent options from their own names", async () => {
    const capture = vi.fn();
    const root = deployTree(capture);
    await runCommand(root, [], { env: { MY_CLI_VERBOSE: "true" } });
    expect(capture).toHaveBeenCalledWith({ verbose: true });
    const issues = await validationIssues(
      reported((onError) =>
        runCommand(root, ["deploy"], { env: { ...base, MY_CLI_VERBOSE: "yes" }, onError }),
      ),
    );
    expect(issues).toEqual([{ arg: "MY_CLI_VERBOSE", message: "expects true, false, 1, 0" }]);
  });

  it("names nested subcommands by their routing keys", async () => {
    const leaf = defineCommand({
      name: "display-name",
      args: z.object({ maxRetries: z.coerce.number() }),
      run: ({ args }) => {
        expect(args.maxRetries).toBe(3);
      },
    });
    const root = defineCommand({
      name: "tool",
      subCommands: { db: defineCommand({ subCommands: { "run-migrations": leaf } }) },
    });
    await expect(
      runCommand(root, ["db", "run-migrations"], {
        env: { TOOL_DB_RUN_MIGRATIONS_MAX_RETRIES: "3" },
      }),
    ).resolves.toBe(0);
  });

  it("reads only explicit names when the root has no name", async () => {
    const root = defineCommand({
      name: "command",
      subCommands: {
        sub: defineCommand({
          args: z.object({
            a: z.string().optional(),
            b: z.string().optional().meta({ env: "B_VALUE" }),
          }),
          run: ({ args }) => {
            expect(args).toEqual({ b: "y" });
          },
        }),
      },
    });
    await expect(
      runCommand(root, ["sub"], { env: { SUB_A: "x", A: "x", B_VALUE: "y" } }),
    ).resolves.toBe(0);
  });

  it("treats an empty value as unset", async () => {
    const capture = vi.fn();
    const command = defineCommand({
      name: "tool",
      args: z.object({ label: z.string().default("fallback"), quiet: z.boolean().default(false) }),
      run: ({ args }) => {
        capture(args);
      },
    });
    await runCommand(command, [], { env: { TOOL_LABEL: "", TOOL_QUIET: "" } });
    expect(capture).toHaveBeenLastCalledWith({ label: "fallback", quiet: false });

    const required = defineCommand({
      name: "tool",
      args: z.object({ label: z.string() }),
      run: ({ args }) => {
        capture(args);
      },
    });
    capture.mockClear();
    await expect(
      runCommand(required, [], { env: { TOOL_LABEL: "" }, onError: () => undefined }),
    ).resolves.toBe(2);
    expect(capture).not.toHaveBeenCalled();
  });

  it("accepts true, false, 1, and 0 for boolean environment values", async () => {
    const command = defineCommand({
      name: "pick",
      args: z.object({ all: z.boolean().default(false) }),
    });
    for (const [value, all] of [
      ["true", true],
      ["1", true],
      ["false", false],
      ["0", false],
    ] as const) {
      await expect(parseArgs(command, [], { env: { PICK_ALL: value } })).resolves.toMatchObject({
        args: { all },
      });
    }
    for (const value of ["yes", "TRUE", " true"]) {
      const issues = await validationIssues(
        reported((onError) => runCommand(command, [], { env: { PICK_ALL: value }, onError })),
      );
      expect(issues).toEqual([{ arg: "PICK_ALL", message: "expects true, false, 1, 0" }]);
    }
  });

  it("reports schema failures by variable name without the value", async () => {
    let ran = false;
    const command = defineCommand({
      name: "tool",
      args: z.object({ port: z.coerce.number().int() }),
      run: () => {
        ran = true;
        return;
      },
    });
    const issues = await validationIssues(
      reported((onError) =>
        runCommand(command, [], { env: { TOOL_PORT: "secret-value" }, onError }),
      ),
    );
    expect(issues).toEqual([{ arg: "TOOL_PORT", message: expect.any(String) }]);
    expect(JSON.stringify(issues)).not.toContain("secret-value");
    expect(ran).toBe(false);
  });

  it("rejects one variable name shared by a parent and a child option", async () => {
    const root = defineCommand({
      name: "my-cli",
      args: z.object({ deployTarget: z.string().optional() }),
      subCommands: {
        deploy: defineCommand({
          args: z.object({ target: z.string() }),
          run: () => undefined,
        }),
      },
    });
    await expect(runCommand(root, ["deploy"], { env: {} })).rejects.toThrow(
      "Environment variable `MY_CLI_DEPLOY_TARGET` is used by both `--deploy-target` and `deploy --target`",
    );
  });

  it.each([
    ["logLevel", "MY_CLI_LOG_LEVEL"],
    ["logFile", "MY_CLI_LOG_FILE"],
    ["logDir", "MY_CLI_LOG_DIR"],
  ])(
    "rejects root option %s colliding with built-in runtime variable %s",
    async (optionKey, envName) => {
      const root = defineCommand({
        name: "my-cli",
        args: z.object({ [optionKey]: z.string().optional() }),
        run: () => undefined,
      });
      await expect(runCommand(root, [], { env: {} })).rejects.toThrow(
        new RegExp(`Environment variable \`${envName}\`.*conflicts with built-in runtime variable`),
      );
      await expect(parseArgs(root, [], { env: { [envName]: "value" } })).resolves.toMatchObject({
        args: { [optionKey]: "value" },
      });
    },
  );

  it("rejects explicit or subcommand env names colliding with built-in runtime variables", async () => {
    const explicitRoot = defineCommand({
      name: "my-cli",
      args: z.object({ format: z.string().optional().meta({ env: "MY_CLI_LOG_FILE" }) }),
      run: () => undefined,
    });
    await expect(runCommand(explicitRoot, [], { env: {} })).rejects.toThrow(
      "Environment variable `MY_CLI_LOG_FILE` for `--format` conflicts with built-in runtime variable `MY_CLI_LOG_FILE`",
    );

    const subcommandRoot = defineCommand({
      name: "my-cli",
      subCommands: {
        log: defineCommand({
          args: z.object({ level: z.string().optional() }),
          run: () => undefined,
        }),
      },
    });
    await expect(runCommand(subcommandRoot, ["log"], { env: {} })).rejects.toThrow(
      "Environment variable `MY_CLI_LOG_LEVEL` for `log --level` conflicts with built-in runtime variable `MY_CLI_LOG_LEVEL`",
    );
  });

  it("allows avoiding runtime variable collisions via env: false, explicit env, or an unnamed root in parseArgs", async () => {
    const capture = vi.fn();
    const root = defineCommand({
      name: "my-cli",
      args: z.object({
        output: z.string().optional().meta({ env: false }),
        logLevel: z.string().optional().meta({ env: "CUSTOM_LEVEL" }),
      }),
      run: ({ args }) => {
        capture(args);
      },
    });
    await expect(
      runCommand(root, ["--output", "out.txt"], { env: { CUSTOM_LEVEL: "info" } }),
    ).resolves.toBe(0);
    expect(capture).toHaveBeenCalledWith({ output: "out.txt", logLevel: "info" });

    const unnamed = defineCommand({
      args: z.object({
        output: z.string().optional(),
        logLevel: z.string().optional(),
      }),
      run: () => undefined,
    });
    await expect(parseArgs(unnamed, ["--output", "a"], { env: {} })).resolves.toMatchObject({
      args: { output: "a" },
    });
  });

  it("keeps concurrent invocations and process.env separate", async () => {
    const before = { ...process.env };
    const first = vi.fn();
    const second = vi.fn();
    await Promise.all([
      runCommand(deployTree(first), ["deploy"], { env: { ...base, MY_CLI_DEPLOY_TARGET: "a" } }),
      runCommand(deployTree(second), ["deploy"], { env: { ...base, MY_CLI_DEPLOY_TARGET: "b" } }),
    ]);
    expect(first).toHaveBeenCalledWith(expect.objectContaining({ target: "a" }));
    expect(second).toHaveBeenCalledWith(expect.objectContaining({ target: "b" }));
    expect(process.env).toEqual(before);
  });

  it("reads the environment in parseArgs only when one is given", async () => {
    const command = defineCommand({
      name: "tool",
      args: z.object({ mode: z.string().optional() }),
    });
    await expect(parseArgs(command, [], { env: { TOOL_MODE: "fast" } })).resolves.toMatchObject({
      args: { mode: "fast" },
    });
    process.env.TOOL_MODE = "fast";
    try {
      await expect(parseArgs(command, [])).resolves.toMatchObject({ args: {} });
    } finally {
      delete process.env.TOOL_MODE;
    }
  });
});

describe("JSON-encoded environment values", () => {
  const ARRAY_MESSAGE = 'expects a JSON array of strings, e.g. ["a","b"]';
  const OBJECT_MESSAGE = "expects a JSON object";

  function convert() {
    return defineCommand({
      name: "convert",
      args: z.object({
        dryRun: z.boolean().default(false),
        tag: z.array(z.string()).default(["default"]),
        filter: z.record(z.string(), z.string()).default({ from: "default" }),
      }),
    });
  }

  function projectConfig(data: Record<string, unknown>): LoadedConfig {
    return { layers: [{ scope: "project", file: "/proj/convert.config.json", data }] };
  }

  async function failure(invocation: Promise<unknown>) {
    const error = await invocation.then(
      () => undefined,
      (reason: unknown) => reason,
    );
    expect(error).toBeInstanceOf(HackshError);
    const detail = (error as HackshError).detail;
    expect(detail.kind).toBe("validation");
    if (detail.kind !== "validation") throw new Error("Expected validation detail");
    return detail.issues;
  }

  it("decodes repeatable and record options from JSON", async () => {
    await expect(
      parseArgs(convert(), [], {
        env: {
          CONVERT_DRY_RUN: "true",
          CONVERT_TAG: '["v1","v2"]',
          CONVERT_FILTER: '{"env":"prod"}',
        },
      }),
    ).resolves.toMatchObject({
      args: { dryRun: true, tag: ["v1", "v2"], filter: { env: "prod" } },
    });
  });

  it("matches CLI semantics for repeated values, including coercion", async () => {
    const command = defineCommand({
      name: "tool",
      args: z.object({ count: z.array(z.coerce.number()) }),
    });
    const fromCli = await parseArgs(command, ["--count", "1", "--count", "2"]);
    const fromEnv = await parseArgs(command, [], { env: { TOOL_COUNT: '["1","2"]' } });
    expect(fromEnv.args).toEqual(fromCli.args);
    expect(fromEnv.args).toEqual({ count: [1, 2] });
  });

  it("replaces config and default values with empty collections", async () => {
    const config = projectConfig({ tag: ["config"], filter: { from: "config" } });
    await expect(
      parseArgs(convert(), [], { env: { CONVERT_TAG: "[]", CONVERT_FILTER: "{}" }, config }),
    ).resolves.toMatchObject({ args: { tag: [], filter: {} } });
    await expect(
      parseArgs(convert(), [], { env: { CONVERT_TAG: '["env"]' }, config }),
    ).resolves.toMatchObject({ args: { tag: ["env"], filter: { from: "config" } } });
  });

  it("treats an empty value as unset", async () => {
    await expect(
      parseArgs(convert(), [], { env: { CONVERT_TAG: "", CONVERT_FILTER: "" } }),
    ).resolves.toMatchObject({ args: { tag: ["default"], filter: { from: "default" } } });
  });

  it.each([
    ["bare scalar", "v1"],
    ["whitespace only", " "],
    ["invalid JSON", "[v1"],
    ["object", '{"a":"b"}'],
    ["null", "null"],
    ["number element", '["a",1]'],
    ["null element", "[null]"],
    ["number", "1"],
  ])("rejects a repeatable value that is not a JSON string array: %s", async (_name, value) => {
    const issues = await failure(parseArgs(convert(), [], { env: { CONVERT_TAG: value } }));
    expect(issues).toEqual([
      {
        arg: "CONVERT_TAG",
        message: ARRAY_MESSAGE,
        reason: "invalid-json",
        option: "tag",
        env: "CONVERT_TAG",
      },
    ]);
  });

  it.each([
    ["whitespace only", " "],
    ["invalid JSON", "{env:prod}"],
    ["array", '["a"]'],
    ["string", '"prod"'],
    ["null", "null"],
  ])("rejects an object value that is not a JSON object: %s", async (_name, value) => {
    const issues = await failure(parseArgs(convert(), [], { env: { CONVERT_FILTER: value } }));
    expect(issues).toEqual([
      {
        arg: "CONVERT_FILTER",
        message: OBJECT_MESSAGE,
        reason: "invalid-json",
        option: "filter",
        env: "CONVERT_FILTER",
      },
    ]);
  });

  it("rejects null even when the object schema is nullable", async () => {
    const command = defineCommand({
      name: "tool",
      args: z.object({ filter: z.object({ env: z.string() }).nullable().optional() }),
    });
    const issues = await failure(parseArgs(command, [], { env: { TOOL_FILTER: "null" } }));
    expect(issues).toMatchObject([{ reason: "invalid-json", message: OBJECT_MESSAGE }]);
  });

  it("never includes the raw value or parser message in issues", async () => {
    const issues = await failure(
      parseArgs(convert(), [], { env: { CONVERT_TAG: "[secret-value", CONVERT_FILTER: "{oops" } }),
    );
    expect(issues.map(({ reason }) => reason)).toEqual(["invalid-json", "invalid-json"]);
    const text = JSON.stringify(issues);
    expect(text).not.toContain("secret-value");
    expect(text).not.toContain("oops");
    expect(text).not.toMatch(/Unexpected|position|JSON\.parse/);
    expect(issues.every((issue) => issue.index === undefined)).toBe(true);
  });

  it("fails on a winning malformed value instead of falling back to config or default", async () => {
    const config = projectConfig({ tag: ["config"] });
    await expect(
      parseArgs(convert(), [], { env: { CONVERT_TAG: "v1" }, config }),
    ).rejects.toSatisfy(
      (err: unknown) => err instanceof HackshError && err.detail.kind === "validation",
    );
    await expect(parseArgs(convert(), [], { env: { CONVERT_FILTER: "[]" } })).rejects.toSatisfy(
      (err: unknown) => err instanceof HackshError && err.detail.kind === "validation",
    );
  });

  it("lets a CLI value shadow a malformed environment value", async () => {
    await expect(
      parseArgs(convert(), ["--tag", "cli", "--filter", '{"a":"cli"}'], {
        env: { CONVERT_TAG: "v1", CONVERT_FILTER: "null" },
      }),
    ).resolves.toMatchObject({ args: { tag: ["cli"], filter: { a: "cli" } } });
  });

  it("reports Zod failures on decoded values with a 1-based index", async () => {
    const command = defineCommand({
      name: "tool",
      args: z.object({ count: z.array(z.coerce.number().int()) }),
    });
    const issues = await failure(parseArgs(command, [], { env: { TOOL_COUNT: '["1","x"]' } }));
    expect(issues).toMatchObject([{ arg: "TOOL_COUNT", env: "TOOL_COUNT", index: 2 }]);
  });

  it("decodes through wrappers, pipes, and zod/mini schemas", async () => {
    const command = defineCommand({
      name: "tool",
      args: z.object({
        tag: z.array(z.string()).optional(),
        label: z.array(z.string()).nullable().default(null),
        joined: z.array(z.string()).transform((values) => values.join("+")),
        filter: z.object({ env: z.string() }).transform((value) => value.env),
      }),
    });
    await expect(
      parseArgs(command, [], {
        env: {
          TOOL_TAG: '["a"]',
          TOOL_LABEL: '["b"]',
          TOOL_JOINED: '["c","d"]',
          TOOL_FILTER: '{"env":"prod"}',
        },
      }),
    ).resolves.toMatchObject({
      args: { tag: ["a"], label: ["b"], joined: "c+d", filter: "prod" },
    });

    const miniCommand = defineCommand({
      name: "tool",
      args: mini.object({
        tag: mini.array(mini.string()),
        bag: mini.optional(mini.record(mini.string(), mini.string())),
      }),
    });
    await expect(
      parseArgs(miniCommand, [], { env: { TOOL_TAG: '["a","b"]', TOOL_BAG: '{"k":"v"}' } }),
    ).resolves.toMatchObject({ args: { tag: ["a", "b"], bag: { k: "v" } } });
    const issues = await failure(parseArgs(miniCommand, [], { env: { TOOL_TAG: "a" } }));
    expect(issues).toMatchObject([{ reason: "invalid-json", message: ARRAY_MESSAGE }]);
  });

  it("reads explicit names on unnamed commands", async () => {
    const command = defineCommand({
      args: z.object({
        tag: z.array(z.string()).optional().meta({ env: "TAGS" }),
        bag: z.record(z.string(), z.string()).optional().meta({ env: "BAG" }),
        other: z.array(z.string()).optional(),
      }),
    });
    await expect(
      parseArgs(command, [], {
        env: { TAGS: '["a"]', BAG: '{"k":"v"}', OTHER: '["ignored"]' },
      }),
    ).resolves.toMatchObject({ args: { tag: ["a"], bag: { k: "v" } } });
  });

  it("ignores disabled names", async () => {
    const command = defineCommand({
      name: "tool",
      args: z.object({ tag: z.array(z.string()).optional().meta({ env: false }) }),
    });
    await expect(parseArgs(command, [], { env: { TOOL_TAG: "v1" } })).resolves.toMatchObject({
      args: {},
    });
  });

  it("rejects sibling and cross-segment collisions on array and object options", async () => {
    const sibling = defineCommand({
      name: "tool",
      args: z.object({
        tag: z.array(z.string()).optional(),
        labels: z.record(z.string(), z.string()).optional().meta({ env: "TOOL_TAG" }),
      }),
      run: () => undefined,
    });
    await expect(runCommand(sibling, [], { env: {} })).rejects.toThrow(
      "Environment variable `TOOL_TAG` is used by both `--tag` and `--labels`",
    );

    const root = defineCommand({
      name: "my-cli",
      args: z.object({ deployTags: z.array(z.string()).optional() }),
      subCommands: {
        deploy: defineCommand({
          args: z.object({ tags: z.object({ a: z.string() }).optional() }),
          run: () => undefined,
        }),
      },
    });
    await expect(runCommand(root, ["deploy", "--help"], { env: {} })).rejects.toThrow(
      "Environment variable `MY_CLI_DEPLOY_TAGS` is used by both `--deploy-tags` and `deploy --tags`",
    );
  });

  it("reserves runtime variables in runCommand but not in parseArgs", async () => {
    const root = defineCommand({
      name: "my-cli",
      args: z.object({ logLevel: z.array(z.string()).optional() }),
      run: () => undefined,
    });
    await expect(runCommand(root, [], { env: {} })).rejects.toThrow(
      "Environment variable `MY_CLI_LOG_LEVEL` for `--log-level` conflicts with built-in runtime variable `MY_CLI_LOG_LEVEL`",
    );
    await expect(
      parseArgs(root, [], { env: { MY_CLI_LOG_LEVEL: '["debug"]' } }),
    ).resolves.toMatchObject({ args: { logLevel: ["debug"] } });
  });

  it("records decoded values in provenance and redacts secrets", async () => {
    const command = defineCommand({
      name: "tool",
      args: z.object({
        tag: z.array(z.string()).optional(),
        keys: z.array(z.string()).optional().meta({ secret: true }),
        vault: z.record(z.string(), z.string()).optional().meta({ secret: true }),
      }),
      run: () => undefined,
    });
    const explained = await explainCommand(command, ["--keys", "cli-secret"], {
      env: {
        TOOL_TAG: '["a","b"]',
        TOOL_KEYS: '["env-secret"]',
        TOOL_VAULT: '{"token":"vault-secret"}',
      },
    });
    expect(explained.ok).toBe(true);
    const fields = explained.segments[0]!.values;
    expect(fields.find((field) => field.name === "tag")).toMatchObject({
      status: "set",
      source: { kind: "env", name: "TOOL_TAG" },
      value: ["a", "b"],
    });
    expect(fields.find((field) => field.name === "keys")).toMatchObject({
      source: { kind: "option", flag: "--keys" },
      redacted: true,
      shadowed: [{ source: { kind: "env", name: "TOOL_KEYS" }, redacted: true }],
    });
    expect(fields.find((field) => field.name === "vault")).toMatchObject({
      source: { kind: "env", name: "TOOL_VAULT" },
      redacted: true,
    });
    const text = JSON.stringify(explained);
    expect(text).not.toContain("env-secret");
    expect(text).not.toContain("vault-secret");
    expect(text).not.toContain("cli-secret");
  });
});

describe("environment names in help", () => {
  it("shows the path-derived names for the routed subcommand", async () => {
    const events: PrintEvent[] = [];
    const printer: Printer = { print: (event) => void events.push(event) };
    await runCommand(deployTree(), ["deploy", "--help"], { printer, env: {} });

    const [event] = events;
    expect(event).toMatchObject({ type: "usage" });
    if (event?.type !== "usage") return;
    expect(event.usage.options.map(({ name, env }) => ({ name, env }))).toEqual([
      { name: "target", env: "MY_CLI_DEPLOY_TARGET" },
      { name: "dry-run", env: "MY_CLI_DEPLOY_DRY_RUN" },
      { name: "token", env: "GITHUB_TOKEN" },
      { name: "debug", env: undefined },
    ]);
    expect(event.text).toContain(
      "--[no-]dry-run  (Default: false) (Env: MY_CLI_DEPLOY_DRY_RUN=true|false|1|0)",
    );
    expect(event.text).toContain("--token=<token>  (Required) (Env: GITHUB_TOKEN)");
  });

  it("shows the JSON encoding for array and object options regardless of valueName", () => {
    const command = defineCommand({
      name: "tool",
      args: z.object({
        tag: z.array(z.string()).meta({ valueName: "TAG" }),
        filter: z.object({ env: z.string() }).meta({ valueName: "FILTER" }),
      }),
    });
    const usage = renderUsage(command);
    expect(usage).toContain(
      "--tag=<TAG>...  (Repeatable) (Required) (Env: TOOL_TAG=<JSON array of strings>)",
    );
    expect(usage).toContain(
      "--filter=<FILTER>  (JSON object) (Required) (Env: TOOL_FILTER=<JSON object>)",
    );
  });

  it("treats a standalone command as the root", () => {
    const command = defineCommand({ name: "tool", args: z.object({ level: z.string() }) });
    expect(renderUsage(command)).toContain("(Env: TOOL_LEVEL)");
    expect(renderUsage(defineCommand({ args: z.object({ level: z.string() }) }))).not.toContain(
      "Env:",
    );
  });
});
