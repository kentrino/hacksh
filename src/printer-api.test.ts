import { describe, expect, it } from "vite-plus/test";
import { eventStream, type PrintEvent, type PrintStream } from "./printer-api.ts";

describe("eventStream", () => {
  it.each(["stdout", "stderr"] as const)("routes usage to its declared stream, %s", (stream) => {
    expect(
      eventStream({
        type: "usage",
        usage: {
          name: "tool",
          synopsis: "tool",
          arguments: [],
          options: [],
          rootOptions: [],
          commands: [],
        },
        text: "USAGE tool",
        stream,
      }),
    ).toBe(stream);
  });

  it.each(["stdout", "stderr"] as const)("routes child %s to stderr", (stream) => {
    expect(eventStream({ type: "exec-output", stream, text: "child output" })).toBe("stderr");
  });

  it.each([
    ["version", { type: "version", version: "1.2.3" }, "stdout"],
    ["text output", { type: "output", kind: "text", text: "result" }, "stdout"],
    ["JSON output", { type: "output", kind: "json", data: { ok: true } }, "stdout"],
    [
      "prompt",
      { type: "prompt", prompt: { kind: "wait", message: "Working", status: "active" } },
      "stdout",
    ],
    [
      "error",
      { type: "error", error: { kind: "error", name: "Error", message: "failed" } },
      "stderr",
    ],
    [
      "log",
      {
        type: "log",
        record: {
          kind: "message",
          level: "info",
          category: [],
          message: "working",
          rawMessage: "working",
          timestamp: 1,
          properties: {},
        },
      },
      "stderr",
    ],
    [
      "exec",
      {
        type: "exec",
        phase: "start",
        command: { file: "git", args: ["status"] },
        stdio: { stdin: "ignore", stdout: "pipe", stderr: "pipe" },
        interactive: false,
      },
      "stderr",
    ],
  ] satisfies [string, PrintEvent, PrintStream][])("routes %s", (_name, event, stream) => {
    expect(eventStream(event)).toBe(stream);
  });
});
