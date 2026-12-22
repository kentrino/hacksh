import { describe, expect, it } from "vite-plus/test";
import { createStubExec, createStubPrompter, runTestCommand } from "hacksh/testing";
import { preview } from "./preview.ts";

describe("preview", () => {
  it.each(["", "render", "config", "config show"])(
    "shows preview help without running a command %s",
    async (path) => {
      const exec = createStubExec(() => ({ stdout: "" }));
      const result = await runTestCommand(preview, [...path.split(" ").filter(Boolean), "--help"], {
        exec,
      });
      expect(result.exitCode).toBe(0);
      expect(exec.calls).toHaveLength(0);
    },
  );

  it("stubs the preview configuration workflow", async () => {
    const prompt = createStubPrompter([
      { kind: "autocomplete", value: "node" },
      { kind: "select", value: "staging" },
      { kind: "text", value: "v1.2.3" },
      { kind: "confirm", value: true },
    ]);
    const result = await runTestCommand(preview, ["configure"], { prompt });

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
});
