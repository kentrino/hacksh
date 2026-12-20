import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import {
  createStubExec,
  createStubPrompter,
  createStubStdin,
  runTestCommand,
} from "hacksh/testing";
import { features, runFeatures } from "./features.ts";
import { preview } from "./preview.ts";

const exampleDir = dirname(fileURLToPath(import.meta.url));
const data = { invokedAt: "2026-01-01T00:00:00.000Z" };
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

  it("runs features types with positionals, arrays, objects, and records", async () => {
    const result = await runTestCommand(
      features,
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
      { data },
    );

    expect(result.exitCode).toBe(0);
    const jsonEvent = result.events.find(
      (event) => event.type === "output" && event.kind === "json",
    );
    expect(jsonEvent?.data).toEqual({
      rootArgs: { profile: "prod", dryRun: false, verbose: false, ascii: false, events: false },
      size: "large",
      items: ["a.txt", "b.txt"],
      count: 3,
      overwrite: false,
      tag: ["v1", "latest"],
      filter: { region: "ap-northeast-1", canary: true },
      labels: { team: "cli" },
    });
  });

  it("loads config and env precedence in features meta", async () => {
    const result = await runTestCommand(features, ["meta", "top-secret", "-X", "direct"], {
      config: { cwd: exampleDir },
      env: { FEATURES_META_DERIVED: "from-env" },
      data,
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

  it("stubs exec in features exec", async () => {
    const exec = createStubExec(() => ({ stdout: "stubbed-output\n" }));
    const result = await runTestCommand(features, ["exec", "--secret", "s3cr3t"], {
      exec,
      data,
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

  it.each([
    ["data", data],
    ["paths", expect.objectContaining({ config: expect.any(String), cache: expect.any(String) })],
    [
      "tree",
      expect.objectContaining({
        name: "features",
        commands: expect.arrayContaining([expect.objectContaining({ name: "autocomplete" })]),
      }),
    ],
  ] as const)("inspects %s without running other features", async (command, expected) => {
    const result = await runTestCommand(features, [command], { data });
    expect(result.exitCode).toBe(0);
    expect(result.events).toEqual([{ type: "output", kind: "json", data: expected }]);
  });

  it("keeps log records separate from command output", async () => {
    const logged = await runTestCommand(features, ["log"], { data });
    expect(logged.exitCode).toBe(0);
    expect(logged.events.some((event) => event.type === "log")).toBe(true);
    expect(logged.events.some((event) => event.type === "output")).toBe(false);
    const printed = await runTestCommand(
      features,
      ["--profile", "prod", "output", "--format", "json"],
      { data },
    );
    expect(printed.exitCode).toBe(0);
    expect(printed.events).toEqual([{ type: "output", kind: "json", data: { profile: "prod" } }]);
  });

  it("stubs the preview configuration workflow", async () => {
    const prompt = createStubPrompter([
      { kind: "autocomplete", value: "node" },
      { kind: "select", value: "staging" },
      { kind: "text", value: "v1.2.3" },
      { kind: "confirm", value: true },
    ]);
    const result = await runTestCommand(preview, ["configure"], { prompt });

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

  it("reads JSON lines from stubbed stdin", async () => {
    const stdinResult = await runTestCommand(features, ["read-json-lines"], {
      data,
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
  });
  it("forwards unknown and passthrough arguments separately", async () => {
    const forwardResult = await runTestCommand(
      features,
      ["allow-unknown-args", "-p", "wrap", "--extra", "pos", "--", "--raw-flag", "value"],
      { data },
    );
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

  it("selects ASCII or default printer in features from parsed root options and env", async () => {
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
        await runFeatures(argv, { env: { NO_COLOR: "1", ...env } });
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
      FEATURES_ASCII: "1",
    });
    expect(viaEnv.stderr).toContain("|  Running final step");
    expect(viaEnv.stderr).not.toContain("│  Running final step");

    const explicitFalse = await capturePrompts(["--ascii=false", "wait", "--duration-ms", "0"], {
      FEATURES_ASCII: "1",
    });
    expect(explicitFalse.stderr).toContain("│  Running final step");
    expect(explicitFalse.stderr).not.toContain("|  Running final step");

    const afterSeparator = await capturePrompts(["wait", "--duration-ms", "0", "--", "--ascii"]);
    expect(afterSeparator.stderr).toContain("│  Running final step");
    expect(afterSeparator.stderr).not.toContain("|  Running final step");
  });

  it("selects event JSON or default printer in features from parsed root options and env", async () => {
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
        await runFeatures(argv, { env: { NO_COLOR: "1", ...env } });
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
      FEATURES_EVENTS: "1",
    });
    expect(JSON.parse(viaEnv.stdout.trim())).toMatchObject({
      type: "output",
      kind: "json",
      data: { prefix: "forwarded" },
    });

    const explicitFalse = await captureStdinForward(["--events=false", "allow-unknown-args"], {
      FEATURES_EVENTS: "1",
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
