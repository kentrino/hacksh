import { expect, it } from "vite-plus/test";
import { openTerminal } from "../../../scripts/test-support/terminal.ts";
import { defineCommand, runCommand } from "./index.ts";
import { createUI, plain, pretty } from "./ui.ts";
import { createPlainPrinter, type PrintEvent } from "./printer-api.ts";

it.each(["plain", "pretty"])("binds the %s UI to runMain", async (kind) => {
  const term = openTerminal(new URL("./fixtures/command-ui.ts", import.meta.url), {
    env: { NO_COLOR: "1", PLAIN: kind === "plain" ? "1" : "" },
  });
  await term.waitFor(kind === "plain" ? "?  Name?" : "▸ Name?");
  term.send("pvo\r");
  const screen = await term.finish(0);
  expect(screen.match(/saved pvo/g)).toHaveLength(1);
  if (kind === "plain") expect(screen).toContain("connected");
});

const command = defineCommand({
  name: "demo",
  run({ logger, output }) {
    logger.info("hello");
    output.println("result");
  },
});

it("binds a fresh plain renderer to each invocation's streams", async () => {
  const ui = plain({ symbols: "ascii" });
  for (const argv of [[], ["--help"]]) {
    let stdout = "";
    let stderr = "";
    await runCommand(command, argv, {
      ui,
      stdout: {
        write(text) {
          stdout += text;
        },
      },
      stderr: {
        write(text) {
          stderr += text;
        },
      },
    });
    if (argv.length) expect(stdout).toContain("demo");
    else {
      expect(stdout).toBe("result\n");
      expect(stderr).toContain("hello");
      expect(stderr).not.toContain("●");
    }
  }
});

it("drains the supplied custom printer and retains command categories", async () => {
  const events: PrintEvent[] = [];
  const ui = createUI({
    printer: {
      async print(event) {
        await Promise.resolve();
        events.push(event);
      },
    },
  });
  await runCommand(command, [], { ui });
  expect(events).toMatchObject([
    { type: "log", record: { category: ["demo"] } },
    { type: "output", text: "result\n" },
  ]);
});

it("rejects ambiguous UI selection before running the command", async () => {
  await expect(
    // @ts-expect-error UI selection is exclusive.
    runCommand(command, [], { ui: pretty(), printer: createPlainPrinter() }),
  ).rejects.toThrow("cannot be combined");
  await expect(
    // @ts-expect-error UI selection is exclusive.
    runCommand(command, [], { ui: plain(), selectPrinter: () => undefined }),
  ).rejects.toThrow("cannot be combined");
});

it("uses the UI streams for setup errors and respects runner overrides", async () => {
  let errors = "";
  let results = "";
  const ui = plain({
    stderr: {
      write(text) {
        errors += text;
      },
    },
    stdout: {
      write() {
        throw new Error("unexpected write");
      },
    },
  });
  await runCommand(command, [], {
    ui,
    stdout: {
      write(text) {
        results += text;
      },
    },
  });
  expect(results).toBe("result\n");
  errors = "";
  await runCommand(command, [], { ui, env: { DEMO_LOG_LEVEL: "invalid" } });
  expect(errors).toContain("DEMO_LOG_LEVEL");
});
