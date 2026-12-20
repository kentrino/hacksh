import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vite-plus/test";
import {
  createStubExec,
  createStubPrompter,
  createStubStdin,
  runTestCommand,
} from "hacksh/testing";
import { cliOptions } from "./cli-options.ts";
import { promptsCli } from "./prompts-cli.ts";
import { stdinForwardCli } from "./stdin-forward-cli.ts";

const exampleDir = dirname(fileURLToPath(import.meta.url));

describe("hacksh examples", () => {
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
});
