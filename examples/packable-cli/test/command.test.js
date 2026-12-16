import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { HackshError } from "hacksh";
import { runTestCommand } from "hacksh/testing";
import { greetCommand } from "../src/command.js";

describe("hacksh-greet", () => {
  it("renders help without executing the handler", async () => {
    const result = await runTestCommand(greetCommand, ["--help"]);
    assert.equal(result.exitCode, 0);
    const usageEvent = result.events.find((event) => event.type === "usage");
    assert.ok(usageEvent);
    assert.match(usageEvent.text, /USAGE hacksh-greet/);
    assert.match(usageEvent.text, /--greeting/);
  });

  it("prints the package version from package.json", async () => {
    const result = await runTestCommand(greetCommand, ["--version"]);
    assert.equal(result.exitCode, 0);
    const versionEvent = result.events.find((event) => event.type === "version");
    assert.equal(versionEvent?.version, "0.1.0");
  });

  it("prints repeated text greetings and logs progress", async () => {
    const result = await runTestCommand(greetCommand, [
      "World",
      "--greeting",
      "Hi",
      "--repeat",
      "2",
    ]);
    assert.equal(result.exitCode, 0);
    const outputs = result.events
      .filter((event) => event.type === "output" && event.kind === "text")
      .map((event) => event.text);
    assert.deepEqual(outputs, ["Hi, World!\n", "Hi, World!\n"]);
    const logEvent = result.events.find((event) => event.type === "log");
    assert.equal(logEvent?.record.message, "Prepared 2 greeting(s) for World");
  });

  it("prints structured JSON when --json is set", async () => {
    const result = await runTestCommand(greetCommand, ["World", "--json"]);
    assert.equal(result.exitCode, 0);
    const jsonEvent = result.events.find(
      (event) => event.type === "output" && event.kind === "json",
    );
    assert.deepEqual(jsonEvent?.data, {
      name: "World",
      greeting: "Hello",
      messages: ["Hello, World!"],
    });
  });

  it("returns exit code 2 on validation errors", async () => {
    const missing = await runTestCommand(greetCommand, []);
    assert.equal(missing.exitCode, 2);
    assert.ok(missing.error instanceof HackshError);
    assert.equal(missing.error.detail.kind, "validation");

    const invalid = await runTestCommand(greetCommand, ["World", "--repeat", "0"]);
    assert.equal(invalid.exitCode, 2);
    assert.ok(invalid.error instanceof HackshError);
    assert.equal(invalid.error.detail.kind, "validation");
  });

  it("returns exit code 1 on domain errors", async () => {
    const result = await runTestCommand(greetCommand, ["   "]);
    assert.equal(result.exitCode, 1);
    assert.ok(result.error instanceof HackshError);
    assert.equal(result.error.detail.kind, "error");
    assert.equal(result.error.message, "Recipient name must not be blank");
  });
});
