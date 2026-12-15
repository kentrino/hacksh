import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import {
  createStubExec,
  createStubPrompter,
  createStubStdin,
  runTestCommand,
} from "hacksh/testing";
import { cliOptions } from "./cli-options.ts";
import { preview } from "./preview.ts";
import { promptsCli, runPromptsCli } from "./prompts-cli.ts";
import { runStdinForwardCli, stdinForwardCli } from "./stdin-forward-cli.ts";

const exampleDir = dirname(fileURLToPath(import.meta.url));
const initialExitCode = process.exitCode;

afterEach(() => {
  vi.restoreAllMocks();
  process.exitCode = initialExitCode;
});

describe("hacksh examples", () => {
  it.each(["", "render", "config", "config show"])(
    "shows preview help without running a command %s",
    async (path) => {
      const exec = createStubExec(() => ({ stdout: "" }));
      const result = await runTestCommand(preview, [...path.split(" ").filter(Boolean), "--help"], {
        exec,
      });
      expect(result.exitCode).toBe(0);
      expect(exec.calls).toHaveLength(0);
    },
  );

  it("renders a named scene without prompts", async () => {
    const exec = createStubExec(() => ({ stdout: "" }));
    const result = await runTestCommand(preview, ["render", "-y", "-n", "Dawn"], { exec });
    expect(result.exitCode).toBe(0);
    expect(exec.calls).toHaveLength(1);
    expect(JSON.stringify(result.events)).toContain("Rendered Dawn over Sapporo");
  });

  it("runs cli-options types with positionals, arrays, objects, and records", async () => {
    const result = await runTestCommand(
      cliOptions,
      [
        "--profile",
        "prod",
        "types",
        "large",
        "a.txt",
        "b.txt",
        "--count",
        "3",
        "--no-overwrite",
        "--tag",
        "v1",
        "--tag",
        "latest",
        "--filter",
        '{"region":"ap-northeast-1","canary":true}',
        "--labels",
        '{"team":"cli"}',
      ],
      { data: { invokedAt: "2026-01-01T00:00:00.000Z" } },
    );

    expect(result.exitCode).toBe(0);
    const jsonEvent = result.events.find(
      (event) => event.type === "output" && event.kind === "json",
    );
    expect(jsonEvent?.data).toEqual({
      rootArgs: { profile: "prod", dryRun: false, verbose: false },
      size: "large",
      items: ["a.txt", "b.txt"],
      count: 3,
      overwrite: false,
      tag: ["v1", "latest"],
      filter: { region: "ap-northeast-1", canary: true },
      labels: { team: "cli" },
    });
  });

  it("loads config and env precedence in cli-options meta", async () => {
    const result = await runTestCommand(cliOptions, ["meta", "top-secret", "-X", "direct"], {
      config: { cwd: exampleDir },
      env: { CLI_OPTIONS_META_DERIVED: "from-env" },
      data: { invokedAt: "2026-01-01T00:00:00.000Z" },
    });

    expect(result.exitCode).toBe(0);
    const jsonEvent = result.events.find(
      (event) => event.type === "output" && event.kind === "json",
    );
    expect(jsonEvent?.data).toEqual({
      profile: "staging",
      derived: "from-env",
      hasCustomEnv: true,
      hasSecretArg: true,
      cliOnly: "direct",
    });
  });

  it("stubs exec in cli-options exec", async () => {
    const exec = createStubExec(() => ({ stdout: "stubbed-output\n" }));
    const result = await runTestCommand(cliOptions, ["exec", "--secret", "s3cr3t"], {
      exec,
      data: { invokedAt: "2026-01-01T00:00:00.000Z" },
    });

    expect(result.exitCode).toBe(0);
    expect(exec.calls.length).toBe(1);
    const jsonEvent = result.events.find(
      (event) => event.type === "output" && event.kind === "json",
    );
    expect(jsonEvent?.data).toEqual({
      status: "succeeded",
      redactedArgs: ["-e", exec.calls[0]?.command.args[1], "***"],
      stdout: "stubbed-output",
      failureReason: undefined,
    });
  });

  it("stubs prompts in prompts-cli all", async () => {
    const prompt = createStubPrompter([
      { kind: "autocomplete", value: "node" },
      { kind: "select", value: "staging" },
      { kind: "text", value: "v1.2.3" },
      { kind: "confirm", value: true },
    ]);
    const result = await runTestCommand(promptsCli, ["all"], { prompt });

    expect(result.exitCode).toBe(0);
    expect(prompt.calls.map((call) => call.kind)).toEqual([
      "autocomplete",
      "select",
      "text",
      "confirm",
    ]);
    expect(
      result.events.filter((event) => event.type === "wait").map((event) => event.wait.status),
    ).toEqual(["active", "closed"]);
    const jsonEvent = result.events.find(
      (event) => event.type === "output" && event.kind === "json",
    );
    expect(jsonEvent?.data).toEqual({
      framework: "node",
      environment: "staging",
      release: "v1.2.3",
      confirmed: true,
    });
  });

  it("stubs stdin and forwards unknown/passthrough args in stdin-forward-cli", async () => {
    const stdinResult = await runTestCommand(stdinForwardCli, ["read-json-lines"], {
      stdin: createStubStdin(['{"name":"alpha","count":1}', '{"name":"beta"}'].join("\n")),
    });
    expect(stdinResult.exitCode).toBe(0);
    const stdinJson = stdinResult.events.find(
      (event) => event.type === "output" && event.kind === "json",
    );
    expect(stdinJson?.data).toEqual({
      count: 2,
      records: [{ name: "alpha", count: 1 }, { name: "beta" }],
    });

    const forwardResult = await runTestCommand(stdinForwardCli, [
      "allow-unknown-args",
      "-p",
      "wrap",
      "--extra",
      "pos",
      "--",
      "--raw-flag",
      "value",
    ]);
    expect(forwardResult.exitCode).toBe(0);
    const forwardJson = forwardResult.events.find(
      (event) => event.type === "output" && event.kind === "json",
    );
    expect(forwardJson?.data).toEqual({
      prefix: "wrap",
      argv: ["-p", "wrap", "--extra", "pos", "--", "--raw-flag", "value"],
      unknown: ["--extra", "pos"],
      passthrough: ["--raw-flag", "value"],
    });
  });

  it("selects ASCII or default printer in prompts-cli from parsed root options and env", async () => {
    const capturePrompts = async (
      argv: readonly string[],
      env: Readonly<Record<string, string | undefined>> = {},
    ) => {
      const logs: string[] = [];
      const errors: string[] = [];
      const logSpy = vi.spyOn(console, "log").mockImplementation((...args) => {
        logs.push(args.map(String).join(" "));
      });
      const errorSpy = vi.spyOn(console, "error").mockImplementation((...args) => {
        errors.push(args.map(String).join(" "));
      });
      try {
        await runPromptsCli(argv, { env: { NO_COLOR: "1", ...env } });
      } finally {
        logSpy.mockRestore();
        errorSpy.mockRestore();
      }
      return { stdout: logs.join("\n"), stderr: errors.join("\n") };
    };

    const viaFlag = await capturePrompts(["--ascii=1", "wait", "--duration-ms", "0"]);
    expect(viaFlag.stderr).toContain("|  Running final step");
    expect(viaFlag.stderr).not.toContain("│  Running final step");

    const viaEnv = await capturePrompts(["wait", "--duration-ms", "0"], {
      PROMPTS_CLI_ASCII: "1",
    });
    expect(viaEnv.stderr).toContain("|  Running final step");
    expect(viaEnv.stderr).not.toContain("│  Running final step");

    const explicitFalse = await capturePrompts(["--ascii=false", "wait", "--duration-ms", "0"], {
      PROMPTS_CLI_ASCII: "1",
    });
    expect(explicitFalse.stderr).toContain("│  Running final step");
    expect(explicitFalse.stderr).not.toContain("|  Running final step");

    const afterSeparator = await capturePrompts(["wait", "--duration-ms", "0", "--", "--ascii"]);
    expect(afterSeparator.stderr).toContain("│  Running final step");
    expect(afterSeparator.stderr).not.toContain("|  Running final step");
  });

  it("selects event JSON or default printer in stdin-forward-cli from parsed root options and env", async () => {
    const captureStdinForward = async (
      argv: readonly string[],
      env: Readonly<Record<string, string | undefined>> = {},
    ) => {
      const stdoutChunks: string[] = [];
      const stderrChunks: string[] = [];
      const logSpy = vi.spyOn(console, "log").mockImplementation((...args) => {
        stdoutChunks.push(`${args.map(String).join(" ")}\n`);
      });
      const errorSpy = vi.spyOn(console, "error").mockImplementation((...args) => {
        stderrChunks.push(`${args.map(String).join(" ")}\n`);
      });
      const stdoutSpy = vi.spyOn(process.stdout, "write").mockImplementation(((chunk: unknown) => {
        stdoutChunks.push(String(chunk));
        return true;
      }) as typeof process.stdout.write);
      const stderrSpy = vi.spyOn(process.stderr, "write").mockImplementation(((chunk: unknown) => {
        stderrChunks.push(String(chunk));
        return true;
      }) as typeof process.stderr.write);
      try {
        await runStdinForwardCli(argv, { env: { NO_COLOR: "1", ...env } });
      } finally {
        logSpy.mockRestore();
        errorSpy.mockRestore();
        stdoutSpy.mockRestore();
        stderrSpy.mockRestore();
      }
      return { stdout: stdoutChunks.join(""), stderr: stderrChunks.join("") };
    };

    const viaFlag = await captureStdinForward(["--events=1", "allow-unknown-args"]);
    expect(JSON.parse(viaFlag.stdout.trim())).toMatchObject({
      type: "output",
      kind: "json",
      data: { prefix: "forwarded" },
    });
    expect(JSON.parse(viaFlag.stderr.trim())).toMatchObject({
      type: "log",
      record: { level: "info" },
    });

    const viaEnv = await captureStdinForward(["allow-unknown-args"], {
      STDIN_FORWARD_CLI_EVENTS: "1",
    });
    expect(JSON.parse(viaEnv.stdout.trim())).toMatchObject({
      type: "output",
      kind: "json",
      data: { prefix: "forwarded" },
    });

    const explicitFalse = await captureStdinForward(["--events=false", "allow-unknown-args"], {
      STDIN_FORWARD_CLI_EVENTS: "1",
    });
    expect(JSON.parse(explicitFalse.stdout.trim())).toEqual({
      prefix: "forwarded",
      argv: [],
      unknown: [],
      passthrough: [],
    });
    expect(explicitFalse.stderr).toContain("Forwarding arguments with prefix forwarded");

    const afterSeparator = await captureStdinForward(["allow-unknown-args", "--", "--events"]);
    expect(JSON.parse(afterSeparator.stdout.trim())).toEqual({
      prefix: "forwarded",
      argv: ["--", "--events"],
      unknown: [],
      passthrough: ["--events"],
    });
  });
});
