import { withContext } from "@hacksh/context";
import { describe, expect, it } from "vite-plus/test";
import {
  createStubExec,
  createStubPrompter,
  createStubStdin,
  throwRecordedViolation,
} from "./index.ts";

describe("createStubExec", () => {
  it("keeps createStubExec throwing outside a command even inside withContext", () => {
    const stub = createStubExec(() => ({ stdout: "ok" }));
    expect(() => stub("git", ["status"])).toThrow(
      "Stub exec must run inside runCommand or runTestCommand",
    );

    const controller = new AbortController();
    withContext({ signal: controller.signal }, () => {
      expect(() => stub("git", ["status"])).toThrow(
        "Stub exec must run inside runCommand or runTestCommand",
      );
    });
  });
});

describe("createStubPrompter", () => {
  it("retains the first setup error for the affected prompter only", async () => {
    const prompt = createStubPrompter([{ kind: "text", value: "x" }]);
    await expect(prompt.text({ message: "Name", validate: () => "too short" })).rejects.toThrow(
      "too short",
    );
    await expect(prompt.confirm({ message: "Continue?" })).rejects.toThrow("No answer");
    expect(() => throwRecordedViolation(undefined, prompt)).toThrow("too short");
    expect(() => throwRecordedViolation(undefined, createStubPrompter())).not.toThrow();
  });

  it("consumes a supplied error without treating it as a setup violation", async () => {
    const error = new Error("cancelled");
    const prompt = createStubPrompter([
      { kind: "text", error },
      { kind: "confirm", value: true },
    ]);
    await expect(prompt.text({ message: "Name" })).rejects.toBe(error);
    await expect(prompt.confirm({ message: "Retry?" })).resolves.toBe(true);
    expect(prompt.calls.map((call) => call.kind)).toEqual(["text", "confirm"]);
    expect(() => throwRecordedViolation(undefined, prompt)).not.toThrow();
  });
});

describe("createStubStdin", () => {
  it.each(["", "入力\n"])("emits %j as UTF-8 followed by EOF exactly once", async (source) => {
    const input = createStubStdin(source, { isTTY: true });
    const events: unknown[] = [];
    input.on("data", (chunk) => events.push(chunk));
    input.on("end", () => events.push("end"));
    input.resume();
    input.resume();
    await Promise.resolve();
    expect(input.isTTY).toBe(true);
    expect(events).toEqual(source ? [new TextEncoder().encode(source), "end"] : ["end"]);
  });
});
