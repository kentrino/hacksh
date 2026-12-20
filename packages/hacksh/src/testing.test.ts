import { describe, expect, expectTypeOf, it } from "vite-plus/test";
import { z } from "zod";
import {
  defineCommand,
  defineCommandWith,
  HackshError,
  type ExecCommand,
  type ExecResult,
  type ExecSuccess,
  type RunCommandOptions,
  type RunMainOptions,
} from "./index.ts";
import type { PrintEvent } from "@hacksh/plain-printer";
import {
  createStubExec,
  createStubPrompter,
  runTestCommand,
  type StubExec,
  type StubPrompter,
} from "./testing.ts";

type Has<T, K extends string> = K extends keyof T ? true : false;

describe("runTestCommand", () => {
  it("keeps prompt and exec on runCommand options only", () => {
    expectTypeOf<Has<RunCommandOptions, "prompt">>().toEqualTypeOf<true>();
    expectTypeOf<Has<RunCommandOptions, "exec">>().toEqualTypeOf<true>();
    expectTypeOf<Has<RunMainOptions, "prompt">>().toEqualTypeOf<false>();
    expectTypeOf<Has<RunMainOptions, "exec">>().toEqualTypeOf<false>();
  });

  it("returns the exit code and output events for a successful command", async () => {
    const seen: PrintEvent[] = [];
    const result = await runTestCommand(
      defineCommand({
        name: "command",
        run({ output }) {
          output.println("ready");
          return 0;
        },
      }),
      [],
      { printer: { print: (event) => void seen.push(event) } },
    );

    expect(result.exitCode).toBe(0);
    expect(result).not.toHaveProperty("error");
    expect(result.events).toEqual([{ type: "output", kind: "text", text: "ready\n" }]);
    expect(seen).toEqual(result.events);
  });

  it("reports argument validation with the same exit code and events as runMain", async () => {
    const result = await runTestCommand(
      defineCommand({
        name: "command",
        args: z.object({ name: z.string() }),
        run() {
          return 0;
        },
      }),
      [],
    );

    expect(result.exitCode).toBe(2);
    expect(result.error).toBeInstanceOf(HackshError);
    expect(result.error?.detail.kind).toBe("validation");
    expect(result.error?.message).toContain("--name");
    expect(result.events.map((event) => event.type)).toEqual(["error", "usage"]);
  });

  it("reports an unknown command with usage on stderr", async () => {
    const result = await runTestCommand(
      defineCommand({ name: "command", subCommands: { ok: defineCommand({ run: () => 0 }) } }),
      ["missing"],
    );

    expect(result.exitCode).toBe(2);
    expect(result.error).toBeInstanceOf(HackshError);
    expect(result.error?.detail.kind).toBe("usage");
    expect(result.error).toMatchObject({ message: "Unknown command `missing`" });
    expect(result.events.map((event) => event.type)).toEqual(["error", "usage"]);
    const usage = result.events[1];
    expect(usage).toMatchObject({ type: "usage", stream: "stderr" });
  });

  it("reports a thrown HackshError and preserves exit detail status", async () => {
    const failure = new HackshError("boom");
    const failed = await runTestCommand(
      defineCommand({
        name: "command",
        run() {
          throw failure;
        },
      }),
      [],
    );
    expect(failed.exitCode).toBe(1);
    expect(failed.error).toBe(failure);
    expect(failed.events).toMatchObject([{ type: "error", error: { message: "boom" } }]);

    const exited = await runTestCommand(
      defineCommand({
        name: "command",
        run() {
          throw new HackshError("lint failed", { kind: "exit", exitCode: 4 });
        },
      }),
      [],
    );
    expect(exited.exitCode).toBe(4);
    expect(exited.error).toBeInstanceOf(HackshError);
    expect(exited.error?.detail).toEqual({ kind: "exit", exitCode: 4 });
    expect(exited.events).toMatchObject([{ type: "error", error: { message: "lint failed" } }]);

    const silent = await runTestCommand(
      defineCommand({
        name: "command",
        run() {
          throw new HackshError("", { kind: "exit", exitCode: 2 });
        },
      }),
      [],
    );
    expect(silent).toMatchObject({ exitCode: 2, events: [] });
    expect(silent.error).toBeInstanceOf(HackshError);
    expect(silent.error?.detail).toEqual({ kind: "exit", exitCode: 2 });

    const cancelled = await runTestCommand(
      defineCommand({
        name: "command",
        run() {
          throw new HackshError("cancelled", {
            kind: "prompt",
            reason: "cancelled",
            prompt: { kind: "text", message: "Name" },
          });
        },
      }),
      [],
    );
    expect(cancelled.exitCode).toBe(130);
    expect(cancelled.error).toBeInstanceOf(HackshError);
    expect(cancelled.error?.detail.kind).toBe("prompt");
  });

  it("passes a HackshError to onError instead of recording an error event", async () => {
    const failure = new HackshError("lint failed", { kind: "exit", exitCode: 5 });
    const reported: unknown[] = [];
    const result = await runTestCommand(
      defineCommand({
        name: "command",
        run() {
          throw failure;
        },
      }),
      [],
      { onError: (error) => void reported.push(error) },
    );
    expect(result).toEqual({ exitCode: 5, error: failure, events: [] });
    expect(reported).toEqual([failure]);
  });

  it("rejects exceptions that runMain does not treat as CLI failures", async () => {
    await expect(
      runTestCommand(
        defineCommand({
          name: "command",
          run() {
            throw new Error("bug");
          },
        }),
        [],
      ),
    ).rejects.toThrow("bug");
  });

  it("accepts typed invocation data", async () => {
    const defineApp = defineCommandWith<{ tenant: string }>();
    const command = defineApp({
      name: "command",
      run({ data }) {
        expectTypeOf(data).toEqualTypeOf<{ tenant: string }>();
        return data.tenant === "acme" ? 0 : 2;
      },
    });

    function omitData() {
      // @ts-expect-error data is required when the command declares it
      void runTestCommand(command, []);
    }
    void omitData;

    const result = await runTestCommand(command, [], { data: { tenant: "acme" } });
    expect(result).toMatchObject({ exitCode: 0 });
  });
});

describe("stubbed prompt and exec", () => {
  it("answers prompts in order and runs the built-in ctx.wait directly", async () => {
    const prompt = createStubPrompter([
      { kind: "text", value: "ada" },
      { kind: "confirm", value: false },
      { kind: "select", value: "staging" },
      { kind: "autocomplete", value: "production" },
    ]);
    let waited = 0;
    const result = await runTestCommand(
      defineCommand({
        name: "command",
        async run({ prompt: ask, wait }) {
          const name = await ask.text({
            message: "Name",
            validate: (value) => (value.length > 0 ? undefined : "required"),
          });
          const confirmed = await ask.confirm({ message: "Deploy?" });
          const selected = await ask.select({
            message: "Environment",
            options: [{ value: "staging" }, { value: "production" }],
          });
          const matched = await ask.autocomplete({
            message: "Target",
            options: [{ value: "staging" }, { value: "production" }],
          });
          waited = await wait(() => name.length, { message: "Saving" });
          return confirmed || selected !== "staging" || matched !== "production" || name !== "ada"
            ? 1
            : 0;
        },
      }),
      [],
      { prompt },
    );

    expect(result.exitCode).toBe(0);
    expect(waited).toBe(3);
    expect(prompt.calls.map((call) => call.kind)).toEqual([
      "text",
      "confirm",
      "select",
      "autocomplete",
    ]);
    expect(prompt.calls[0]).toMatchObject({ options: { message: "Name" } });
    expect(result.events.filter((event) => event.type === "wait")).toEqual([
      { type: "wait", wait: { message: "Saving", status: "active" } },
      { type: "wait", wait: { message: "Saving", status: "closed" } },
    ]);
  });

  it("supports password and multiselect stub answers without exposing secrets in call history", async () => {
    const secret = "shh-super-secret";
    const prompt = createStubPrompter([
      { kind: "password", value: secret },
      { kind: "multiselect", value: ["cli", "core"] },
    ]);
    let observedToken = "";
    let observedTargets: string[] = [];
    const result = await runTestCommand(
      defineCommand({
        name: "command",
        async run({ prompt: ask }) {
          observedToken = await ask.password({ message: "API token" });
          observedTargets = await ask.multiselect({
            message: "Packages",
            options: [
              { value: "cli", priority: 2 },
              { value: "core", priority: 1 },
            ],
            min: 1,
            max: 2,
            sortBy: (item) => item.priority,
          });
        },
      }),
      [],
      { prompt },
    );

    expect(result.exitCode).toBe(0);
    expect(observedToken).toBe(secret);
    // Display order after sortBy: core before cli
    expect(observedTargets).toEqual(["core", "cli"]);
    expect(prompt.calls).toEqual([
      { kind: "password", options: { message: "API token" } },
      expect.objectContaining({ kind: "multiselect" }),
    ]);
    expect(JSON.stringify(prompt.calls)).not.toContain(secret);
    expect(JSON.stringify(prompt.calls)).not.toContain(String(secret.length));
    expect(JSON.stringify(result.events)).not.toContain(secret);
  });

  it("rejects invalid stub answers for password and multiselect", async () => {
    const badPassword = createStubPrompter([{ kind: "password", value: 123 as unknown as string }]);
    await expect(
      runTestCommand(
        defineCommand({
          name: "command",
          async run({ prompt }) {
            await prompt.password({ message: "API token" });
          },
        }),
        [],
        { prompt: badPassword },
      ),
    ).rejects.toThrow("Password answer must be a string: API token");

    const tooFew = createStubPrompter([{ kind: "multiselect", value: [] }]);
    await expect(
      runTestCommand(
        defineCommand({
          name: "command",
          async run({ prompt }) {
            await prompt.multiselect({
              message: "Packages",
              options: [{ value: "cli" }, { value: "core" }],
              min: 1,
            });
          },
        }),
        [],
        { prompt: tooFew },
      ),
    ).rejects.toThrow("Multiselect answer has fewer than 1 choices: Packages");

    const unknownChoice = createStubPrompter([{ kind: "multiselect", value: ["unknown"] }]);
    await expect(
      runTestCommand(
        defineCommand({
          name: "command",
          async run({ prompt }) {
            await prompt.multiselect({
              message: "Packages",
              options: [{ value: "cli" }],
            });
          },
        }),
        [],
        { prompt: unknownChoice },
      ),
    ).rejects.toThrow('Answer "unknown" is not a multiselect choice: Packages');
  });

  it("throws a supplied prompt error without marking the answer as a setup failure", async () => {
    const prompt = createStubPrompter([{ kind: "confirm", error: new Error("closed") }]);
    const result = await runTestCommand(
      defineCommand({
        name: "command",
        async run({ prompt: ask }) {
          try {
            await ask.confirm({ message: "Deploy?" });
            return 0;
          } catch (error) {
            return error instanceof Error && error.message === "closed" ? 7 : 1;
          }
        },
      }),
      [],
      { prompt },
    );

    expect(result).toMatchObject({ exitCode: 7 });
    expect(result).not.toHaveProperty("error");
  });

  it("records exec calls in order and applies production exec behavior", async () => {
    const seen: string[] = [];
    const exec = createStubExec((call) => {
      seen.push(call.command.file);
      if (call.command.file === "read")
        return { stdout: "state\n\n", stderr: "warn\r\n", exitCode: 2 };
      if (call.command.file === "make") return { stdout: "built\n", stderr: "" };
      throw new Error(`handler saw ${call.command.file}`);
    });
    let success: ExecSuccess | undefined;
    const result = await runTestCommand(
      defineCommand({
        name: "command",
        async run({ exec: runExec, output }) {
          const read = await runExec("read", ["--token", "secret"], {
            reject: false,
            redact: ["secret"],
            cwd: "repo",
          });
          const skipped = await runExec("write", ["out"], {
            dryRun: true,
            cwd: "repo",
            stdin: "inherit",
            stdout: "inherit",
            stderr: "inherit",
            interactive: true,
          });
          success = await runExec("make", ["build"]);
          output.println(success.stdout);
          return read.status === "failed" &&
            read.reason === "exit-code" &&
            read.exitCode === 2 &&
            read.stdout === "state\n" &&
            read.stderr === "warn" &&
            read.command.args[1] === "***" &&
            read.command.cwd === "repo" &&
            skipped.status === "skipped" &&
            skipped.command.cwd === "repo"
            ? 0
            : 1;
        },
      }),
      [],
      { exec },
    );

    expect(result.exitCode).toBe(0);
    expect(success?.stdout).toBe("built");
    expect(seen).toEqual(["read", "make"]);
    expect(exec.calls.map((call) => call.command.file)).toEqual(["read", "write", "make"]);
    expect(exec.calls[0]).toMatchObject({
      command: { file: "read", args: ["--token", "secret"], cwd: "repo" },
      options: { reject: false, redact: ["secret"], cwd: "repo" },
    });
    expect(exec.calls[1]?.options).toMatchObject({ dryRun: true, cwd: "repo" });
    expect(
      result.events.filter((event) => event.type === "exec").map((event) => event.phase),
    ).toEqual(["start", "skip", "start"]);
  });

  it("records the unredacted command for each exec call and passes it to the handler", async () => {
    const seen: ExecCommand[] = [];
    const exec = createStubExec((call) => {
      seen.push(call.command);
      return call.command.file === "make" ? { stdout: "ok\n" } : { stdout: "other\n" };
    });
    const results: ExecResult[] = [];
    await runTestCommand(
      defineCommand({
        name: "command",
        async run({ exec: runExec }) {
          results.push(await runExec("make", ["--token", "a"], { redact: ["a"] }));
          results.push(await runExec("tool", undefined, { cwd: "sub" }));
        },
      }),
      [],
      { exec },
    );
    expect(seen).toEqual(exec.calls.map((call) => call.command));
    expect(exec.calls[0]?.command).toEqual({
      file: "make",
      args: ["--token", "a"],
      cwd: undefined,
    });
    expect(results[0]?.command).toEqual({
      file: "m***ke",
      args: ["--token", "***"],
      cwd: undefined,
    });
    expect(exec.calls[1]?.command).toEqual({ file: "tool", args: [], cwd: "sub" });
  });

  it("rejects an exec call with invalid arguments without recording it", async () => {
    const exec = createStubExec(() => ({}));
    let returned: unknown;
    let caught: unknown;
    await runTestCommand(
      defineCommand({
        name: "command",
        async run({ exec: runExec }) {
          returned = (runExec as (file: string, args: unknown) => Promise<ExecResult>)("x", [1]);
          caught = await (returned as Promise<ExecResult>).catch((error: unknown) => error);
        },
      }),
      [],
      { exec },
    );
    expect(returned).toBeInstanceOf(Promise);
    expect(caught).toBeInstanceOf(TypeError);
    expect(exec.calls).toEqual([]);
  });

  it("turns a rejected command into HackshError with exec detail and runs an inherited stream", async () => {
    let ran = false;
    const exec = createStubExec((call) => {
      ran = true;
      return { stdout: "no\n", stderr: "bad\n", exitCode: call.command.file === "tool" ? 3 : 0 };
    });
    const rejected = await runTestCommand(
      defineCommand({
        name: "command",
        async run({ exec: runExec }) {
          await runExec("tool", ["--", "a b"]);
        },
      }),
      [],
      { exec },
    );
    expect(rejected.exitCode).toBe(1);
    expect(rejected.error).toBeInstanceOf(HackshError);
    expect(rejected.error?.detail).toMatchObject({
      kind: "exec",
      result: { reason: "exit-code", exitCode: 3, stdout: "no", stderr: "bad" },
    });

    ran = false;
    const blocked = await runTestCommand(
      defineCommand({
        name: "command",
        async run({ exec: runExec }) {
          await runExec("child", [], { stdout: "inherit" });
        },
      }),
      [],
      { exec },
    );
    expect(blocked.exitCode).toBe(0);
    expect(ran).toBe(true);
  });
});

describe("stub setup failures", () => {
  it("fails an unexpected exec even when the command catches it", async () => {
    const exec = createStubExec();
    const error = await runTestCommand(
      defineCommand({
        name: "command",
        async run({ exec: runExec }) {
          try {
            await runExec("git", ["status"]);
            return 0;
          } catch {
            return 0;
          }
        },
      }),
      [],
      { exec },
    ).then(
      () => undefined,
      (caught: unknown) => caught,
    );

    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(HackshError);
    expect(error).toMatchObject({ message: "Unexpected command: git status" });
    expect(exec.calls).toEqual([
      { command: { file: "git", args: ["status"], cwd: undefined }, options: undefined },
    ]);
  });

  it("fails a missing, mismatched, or invalid prompt answer even when the command catches it", async () => {
    const missing = createStubPrompter([]);
    await expect(
      runTestCommand(
        defineCommand({
          name: "command",
          async run({ prompt }) {
            try {
              await prompt.text({ message: "Name" });
            } catch {
              return 0;
            }
          },
        }),
        [],
        { prompt: missing },
      ),
    ).rejects.toThrow("No answer for text prompt: Name");

    const mismatched = createStubPrompter([{ kind: "confirm", value: true }]);
    await expect(
      runTestCommand(
        defineCommand({
          name: "command",
          async run({ prompt }) {
            try {
              await prompt.text({ message: "Name" });
            } catch {
              return 0;
            }
          },
        }),
        [],
        { prompt: mismatched },
      ),
    ).rejects.toThrow("Expected a text prompt answer and received confirm: Name");

    const invalid = createStubPrompter([{ kind: "text", value: "a" }]);
    await expect(
      runTestCommand(
        defineCommand({
          name: "command",
          async run({ prompt }) {
            try {
              await prompt.text({
                message: "Name",
                validate: (value) => (value.length < 2 ? "too short" : undefined),
              });
            } catch {
              return 0;
            }
          },
        }),
        [],
        { prompt: invalid },
      ),
    ).rejects.toThrow("too short");

    const choice = createStubPrompter([{ kind: "select", value: "dev" }]);
    await expect(
      runTestCommand(
        defineCommand({
          name: "command",
          async run({ prompt }) {
            try {
              await prompt.select({
                message: "Environment",
                options: [{ value: "staging" }, { value: "production" }],
              });
            } catch {
              return 0;
            }
          },
        }),
        [],
        { prompt: choice },
      ),
    ).rejects.toThrow('Answer "dev" is not a select choice: Environment');

    const confirmed = createStubPrompter([{ kind: "confirm", value: "yes" as never }]);
    await expect(
      runTestCommand(
        defineCommand({
          name: "command",
          async run({ prompt }) {
            try {
              await prompt.confirm({ message: "Deploy?" });
            } catch {
              return 0;
            }
          },
        }),
        [],
        { prompt: confirmed },
      ),
    ).rejects.toThrow("Confirm answer must be a boolean: Deploy?");
  });

  it("uses a failing exec and an empty prompter when neither is provided", async () => {
    await expect(
      runTestCommand(
        defineCommand({
          name: "command",
          async run({ exec }) {
            try {
              await exec("git", ["push"]);
            } catch {
              return 0;
            }
          },
        }),
        [],
      ),
    ).rejects.toThrow("Unexpected command: git push");

    await expect(
      runTestCommand(
        defineCommand({
          name: "command",
          async run({ prompt }) {
            try {
              await prompt.confirm({ message: "Deploy?" });
            } catch {
              return 0;
            }
          },
        }),
        [],
      ),
    ).rejects.toThrow("No answer for confirm prompt: Deploy?");
  });
});

describe("concurrent runs", () => {
  it("keeps answers, events, and exec calls on the call that created them", async () => {
    async function runOne(id: "left" | "right") {
      const prompt: StubPrompter = createStubPrompter([{ kind: "text", value: id }]);
      const exec: StubExec = createStubExec(() => ({ stdout: `${id}\n` }));
      const result = await runTestCommand(
        defineCommand({
          name: "command",
          async run({ prompt: ask, exec: runExec, output }) {
            const answer = await ask.text({ message: id });
            const ran = await runExec(id, [answer]);
            output.println(`${answer}:${ran.stdout}`);
            await new Promise((resolve) => setTimeout(resolve, 5));
          },
        }),
        [],
        { prompt, exec },
      );
      return { prompt, exec, result };
    }

    const [left, right] = await Promise.all([runOne("left"), runOne("right")]);

    expect(left.prompt.calls).toEqual([{ kind: "text", options: { message: "left" } }]);
    expect(right.prompt.calls).toEqual([{ kind: "text", options: { message: "right" } }]);
    expect(left.exec.calls).toEqual([
      { command: { file: "left", args: ["left"], cwd: undefined }, options: undefined },
    ]);
    expect(right.exec.calls).toEqual([
      { command: { file: "right", args: ["right"], cwd: undefined }, options: undefined },
    ]);
    expect(left.result.events).toContainEqual({
      type: "output",
      kind: "text",
      text: "left:left\n",
    });
    expect(right.result.events).toContainEqual({
      type: "output",
      kind: "text",
      text: "right:right\n",
    });
    expect(left.result.events).not.toEqual(right.result.events);
    expect(left.result.exitCode).toBe(0);
    expect(right.result.exitCode).toBe(0);
  });
});
