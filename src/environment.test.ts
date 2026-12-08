import { describe, expect, it, vi } from "vite-plus/test";
import { z } from "zod";
import {
  defineCommand,
  parseArgs,
  renderUsage,
  runCommand,
  HackshValidationError,
  type HackshError,
} from "./index.ts";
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
  expect(error).toBeInstanceOf(HackshValidationError);
  return (error as HackshValidationError).issues.map(({ arg, message }) => ({ arg, message }));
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

  it("treats a standalone command as the root", () => {
    const command = defineCommand({ name: "tool", args: z.object({ level: z.string() }) });
    expect(renderUsage(command)).toContain("(Env: TOOL_LEVEL)");
    expect(renderUsage(defineCommand({ args: z.object({ level: z.string() }) }))).not.toContain(
      "Env:",
    );
  });
});
