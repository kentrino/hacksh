import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { dirname } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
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

await describe("hacksh examples", async () => {
  await it("pipes the dashboard artwork to stdout and sampling diagnostics to stderr", async () => {
    const { stdout, stderr } = await promisify(execFile)(
      process.execPath,
      [fileURLToPath(new URL("./dashboard.ts", import.meta.url))],
      { timeout: 4000 },
    );

    const [title, ...art] = stdout.trimEnd().split("\n");
    assert.equal(title, "Aurora over the Arctic");
    assert.equal(art.length, 15);
    assert.match(art.join("\n"), /[░▒▓█]/u);
    assert.equal(stdout.includes("\x1b"), false);
    assert.doesNotMatch(stdout, /Column /u);
    assert.match(stderr, /Column 00: curtain edge 8\.00/u);
    assert.match(stderr, /Column 62: curtain edge/u);
    assert.doesNotMatch(stderr, /Aurora over the Arctic/u);
  });

  await it("runs cli-options types with positionals, arrays, objects, and records", async () => {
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

    assert.equal(result.exitCode, 0);
    const jsonEvent = result.events.find(
      (event) => event.type === "output" && event.kind === "json",
    );
    assert.deepEqual(jsonEvent?.data, {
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

  await it("loads config and env precedence in cli-options meta", async () => {
    const result = await runTestCommand(cliOptions, ["meta", "top-secret", "-X", "direct"], {
      config: { cwd: exampleDir },
      env: { CLI_OPTIONS_META_DERIVED: "from-env" },
      data: { invokedAt: "2026-01-01T00:00:00.000Z" },
    });

    assert.equal(result.exitCode, 0);
    const jsonEvent = result.events.find(
      (event) => event.type === "output" && event.kind === "json",
    );
    assert.deepEqual(jsonEvent?.data, {
      profile: "staging",
      derived: "from-env",
      hasCustomEnv: true,
      hasSecretArg: true,
      cliOnly: "direct",
    });
  });

  await it("stubs exec in cli-options exec", async () => {
    const exec = createStubExec(() => ({ stdout: "stubbed-output\n" }));
    const result = await runTestCommand(cliOptions, ["exec", "--secret", "s3cr3t"], {
      exec,
      data: { invokedAt: "2026-01-01T00:00:00.000Z" },
    });

    assert.equal(result.exitCode, 0);
    assert.equal(exec.calls.length, 1);
    const jsonEvent = result.events.find(
      (event) => event.type === "output" && event.kind === "json",
    );
    assert.deepEqual(jsonEvent?.data, {
      status: "succeeded",
      redactedArgs: ["-e", exec.calls[0]?.command.args[1], "***"],
      stdout: "stubbed-output",
      failureReason: undefined,
    });
  });

  await it("stubs prompts in prompts-cli all", async () => {
    const prompt = createStubPrompter([
      { kind: "autocomplete", value: "node" },
      { kind: "select", value: "staging" },
      { kind: "text", value: "v1.2.3" },
      { kind: "confirm", value: true },
    ]);
    const result = await runTestCommand(promptsCli, ["all"], { prompt });

    assert.equal(result.exitCode, 0);
    assert.deepEqual(
      prompt.calls.map((call) => call.kind),
      ["autocomplete", "select", "text", "confirm"],
    );
    assert.deepEqual(
      result.events.filter((event) => event.type === "wait").map((event) => event.wait.status),
      ["active", "closed"],
    );
    const jsonEvent = result.events.find(
      (event) => event.type === "output" && event.kind === "json",
    );
    assert.deepEqual(jsonEvent?.data, {
      framework: "node",
      environment: "staging",
      release: "v1.2.3",
      confirmed: true,
    });
  });

  await it("stubs stdin and forwards unknown/passthrough args in stdin-forward-cli", async () => {
    const stdinResult = await runTestCommand(stdinForwardCli, ["read-json-lines"], {
      stdin: createStubStdin(['{"name":"alpha","count":1}', '{"name":"beta"}'].join("\n")),
    });
    assert.equal(stdinResult.exitCode, 0);
    const stdinJson = stdinResult.events.find(
      (event) => event.type === "output" && event.kind === "json",
    );
    assert.deepEqual(stdinJson?.data, {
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
    assert.equal(forwardResult.exitCode, 0);
    const forwardJson = forwardResult.events.find(
      (event) => event.type === "output" && event.kind === "json",
    );
    assert.deepEqual(forwardJson?.data, {
      prefix: "wrap",
      argv: ["-p", "wrap", "--extra", "pos", "--", "--raw-flag", "value"],
      unknown: ["--extra", "pos"],
      passthrough: ["--raw-flag", "value"],
    });
  });
});
