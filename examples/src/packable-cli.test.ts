import { execFileSync } from "node:child_process";
import { accessSync, constants } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vite-plus/test";

const registerSource = fileURLToPath(new URL("./register-source.ts", import.meta.url));
const packableCliDir = fileURLToPath(new URL("../packable-cli", import.meta.url));
const packableBin = fileURLToPath(new URL("../packable-cli/bin/hacksh-greet.js", import.meta.url));
const packableTest = fileURLToPath(
  new URL("../packable-cli/test/command.test.js", import.meta.url),
);

describe("packable-cli example", () => {
  it("keeps the bin entrypoint executable", () => {
    expect(() => accessSync(packableBin, constants.X_OK)).not.toThrow();
  });

  it("passes its node:test suite", () => {
    const stdout = execFileSync(
      process.execPath,
      ["--import", registerSource, "--test", packableTest],
      { cwd: packableCliDir, encoding: "utf8" },
    );
    expect(stdout).toContain("pass 6");
    expect(stdout).toContain("fail 0");
  });

  it("runs the bin entrypoint for --help and JSON output", () => {
    const help = execFileSync(
      process.execPath,
      ["--import", registerSource, packableBin, "--help"],
      {
        cwd: packableCliDir,
        encoding: "utf8",
      },
    );
    expect(help).toContain("USAGE hacksh-greet");

    const json = execFileSync(
      process.execPath,
      ["--import", registerSource, packableBin, "World", "--json"],
      { cwd: packableCliDir, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
    );
    expect(JSON.parse(json)).toEqual({
      name: "World",
      greeting: "Hello",
      messages: ["Hello, World!"],
    });
  });
});
