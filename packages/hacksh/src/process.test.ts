import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vite-plus/test";

const exitFixture = fileURLToPath(new URL("./fixtures/exit-cli.ts", import.meta.url));
const signalFixturePath = fileURLToPath(new URL("./fixtures/signal-cli.ts", import.meta.url));

describe("real process behavior", () => {
  it("exits zero after a successful command", () => {
    const result = spawnSync(process.execPath, [exitFixture, "--count", "3"], {
      encoding: "utf8",
    });
    expect(result.status).toBe(0);
    expect(result.stdout).toBe("3\n");
    expect(result.stderr).toBe("");
  });

  it.each([0, 7, 255])("uses the returned exit status %i without error reporting", (code) => {
    const result = spawnSync(
      process.execPath,
      [exitFixture, "--count", "3", "--exit-code", String(code)],
      { encoding: "utf8" },
    );
    expect(result.status).toBe(code);
    expect(result.stdout).toBe("3\n");
    expect(result.stderr).toBe("");
  });

  it.each([
    ["--exit-code", "3\ncompleted\n"],
    ["--throw-exit-code", "completed\n"],
  ])("allows pending work to finish naturally for %s 0", (option, stdout) => {
    const result = spawnSync(
      process.execPath,
      [exitFixture, "--count", "3", option, "0", "--deferred-output"],
      { encoding: "utf8" },
    );
    expect(result.status).toBe(0);
    expect(result.stdout).toBe(stdout);
    expect(result.stderr).toBe("");
  });

  it("reports HackshError and exits one", () => {
    const result = spawnSync(process.execPath, [exitFixture, "--count", "3", "--fail"], {
      encoding: "utf8",
    });
    expect(result.status).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain("fixture failed");
    expect(result.stderr).not.toContain("USAGE");
  });

  it.each([0, 9])("preserves explicit exit HackshError status %i without a message", (code) => {
    const result = spawnSync(
      process.execPath,
      [exitFixture, "--count", "3", "--throw-exit-code", String(code)],
      { encoding: "utf8" },
    );
    expect(result.status).toBe(code);
    expect(result.stdout).toBe("");
    expect(result.stderr).toBe("");
  });

  it("reports an invalid returned exit status and exits with 1", () => {
    const argv = [exitFixture, "--count", "3", "--exit-code", "1.5"];
    const result = spawnSync(process.execPath, argv, { encoding: "utf8" });
    expect(result.status).toBe(1);
    expect(result.stdout).toBe("3\n");
    expect(result.stderr).toContain("Exit code must be an integer from 0 to 255");
    expect(result.stderr).not.toMatch(/^TypeError:/m);
    expect(result.stderr).not.toMatch(/^\s+at /m);
    expect(result.stderr).not.toContain("USAGE");

    const debug = spawnSync(process.execPath, argv, {
      encoding: "utf8",
      env: { ...process.env, EXIT_FIXTURE_LOG_LEVEL: "debug" },
    });
    expect(debug.status).toBe(1);
    expect(debug.stderr).toContain("TypeError: Exit code must be an integer from 0 to 255");
    expect(debug.stderr).toMatch(/^.*\s+at /m);
  });

  it("prints help to stdout and exits zero", () => {
    const result = spawnSync(process.execPath, [exitFixture, "--help"], {
      encoding: "utf8",
    });
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("USAGE exit-fixture [OPTIONS]");
    expect(result.stderr).toBe("");
  });

  it("exits two and prints validation details plus usage", () => {
    const result = spawnSync(process.execPath, [exitFixture, "--count", "bad"], {
      encoding: "utf8",
    });
    expect(result.status).toBe(2);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain("Invalid arguments:");
    expect(result.stderr).toContain("--count:");
    expect(result.stderr).toContain("USAGE exit-fixture [OPTIONS]");
  });

  it("prints uncolored help under CI without an NDJSON envelope", () => {
    const result = spawnSync(process.execPath, [exitFixture, "--help"], {
      encoding: "utf8",
      env: { ...process.env, CI: "1" },
    });
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("USAGE exit-fixture");
    expect(result.stdout).not.toContain("\u001b[");
    expect(result.stdout).not.toContain('{"type":');
    expect(result.stderr).toBe("");
  });

  async function signalFixture(args: string[], signals: NodeJS.Signals[]): Promise<number | null> {
    const child = spawn(process.execPath, [signalFixturePath, ...args], {
      stdio: ["ignore", "pipe", "pipe"],
    });
    const exited = once(child, "exit");
    const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
    await lines.next();
    for (const signal of signals) {
      child.kill(signal);
      await lines.next();
    }
    const [code] = (await exited) as [number | null];
    return code;
  }

  it.each([
    ["SIGINT", 130],
    ["SIGTERM", 143],
  ] as const)("exits %i after %s aborts the invocation", async (signal, code) => {
    await expect(signalFixture([], [signal])).resolves.toBe(code);
  });

  it("exits on a second SIGINT when run ignores the abort", async () => {
    await expect(signalFixture(["--ignore-abort"], ["SIGINT", "SIGINT"])).resolves.toBe(130);
  });
});
