import { fileURLToPath } from "node:url";
import { API } from "typescript/unstable/sync";
import { describe, expect, it } from "vite-plus/test";
import { eventStream, type PrintEvent, type PrintStream } from "./printer-api.ts";

it("exports each public name from at most one of hacksh and hacksh/printer, except shared ones", () => {
  const root = fileURLToPath(new URL("./index.ts", import.meta.url));
  const printer = fileURLToPath(new URL("./printer-api.ts", import.meta.url));
  const config = fileURLToPath(new URL("../../../tsconfig.json", import.meta.url));
  const api = new API();
  try {
    using snapshot = api.updateSnapshot({ openProjects: [config] });
    const project = snapshot.getProject(config);
    if (!project) throw new Error(`Missing TypeScript project: ${config}`);
    const { program, checker } = project;
    const exportsOf = (path: string) => {
      const source = program.getSourceFile(path);
      const module = source && checker.getSymbolAtLocation(source);
      if (!module) throw new Error(`Missing entry point module: ${path}`);
      return checker.getExportsOfModule(module).map((symbol) => symbol.name);
    };
    const printerExports = new Set(exportsOf(printer));
    // `NonInteractiveReason` types both `TerminalMode` (hacksh/printer) and
    // `HackshPromptError.nonInteractiveReason` (hacksh), so both entry points name it.
    const shared = new Set(["NonInteractiveReason"]);
    expect(
      exportsOf(root)
        .filter((name) => printerExports.has(name) && !shared.has(name))
        .sort(),
    ).toEqual([]);
  } finally {
    api.close();
  }
});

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
          builtins: [],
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
      {
        type: "prompt",
        prompt: { kind: "confirm", message: "Continue?", status: "active", value: false },
      },
      "stderr",
    ],
    ["wait", { type: "wait", wait: { message: "Working", status: "active" } }, "stderr"],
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
