import { execFileSync } from "node:child_process";
import { accessSync, constants } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vite-plus/test";

const registerSource = fileURLToPath(new URL("./test-support/register-source.ts", import.meta.url));
const greetDir = fileURLToPath(new URL("../examples/greet", import.meta.url));
const packableBin = fileURLToPath(
  new URL("../examples/greet/bin/hacksh-greet.js", import.meta.url),
);
const packableTest = fileURLToPath(
  new URL("../examples/greet/test/command.test.js", import.meta.url),
);

describe("greet example", () => {
  it("keeps the bin entrypoint executable", () => {
    expect(() => accessSync(packableBin, constants.X_OK)).not.toThrow();
  });

  it("passes its node:test suite", () => {
    const stdout = execFileSync(
      process.execPath,
      ["--import", registerSource, "--test", packableTest],
      { cwd: greetDir, encoding: "utf8" },
    );
    expect(stdout).toContain("fail 0");
  });

  it("runs the bin entrypoint for --help and JSON output", () => {
    const help = execFileSync(
      process.execPath,
      ["--import", registerSource, packableBin, "--help"],
      {
        cwd: greetDir,
        encoding: "utf8",
      },
    );
    expect(help).toContain("USAGE hacksh-greet");

    const json = execFileSync(
      process.execPath,
      ["--import", registerSource, packableBin, "World", "--json"],
      { cwd: greetDir, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
    );
    expect(JSON.parse(json)).toEqual({
      name: "World",
      greeting: "Hello",
      messages: ["Hello, World!"],
    });
  });
});
