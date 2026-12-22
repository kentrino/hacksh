import { expect, it } from "vite-plus/test";
import { openTerminal } from "../../../scripts/test-support/terminal.ts";
import { createUI, plain } from "./ui.ts";
import { type PrintEvent } from "./printer-api.ts";

it.each(["plain", "pretty"])(
  "shares the %s terminal between prompts, waits and logs",
  async (kind) => {
    const term = openTerminal(new URL("./fixtures/standalone-ui.ts", import.meta.url), {
      args: ["--" + kind],
    });
    await term.waitFor("Targets?");
    term.send("\r");
    const screen = await term.finish(0);
    for (const message of ["Preparing", "Targets?: web", "Building", "Finished", '"web"']) {
      expect(screen).toContain(message);
    }
  },
);

it("serializes all events on a custom printer", async () => {
  const events: PrintEvent[] = [];
  const ui = createUI({
    category: ["build"],
    printer: {
      async print(event) {
        await Promise.resolve();
        events.push(event);
      },
    },
  });
  ui.logger.info("start");
  expect(await ui.wait(() => 42, { message: "compile" })).toBe(42);
  ui.output.println("done");
  await ui.flush();
  expect(events).toMatchObject([
    { type: "log", record: { category: ["build"] } },
    { type: "wait", wait: { status: "active" } },
    { type: "wait", wait: { status: "closed" } },
    { type: "output", text: "done\n" },
  ]);
});

it("reports queued write failures on flush and can start another batch", async () => {
  let attempts = 0;
  const ui = createUI({
    printer: {
      print() {
        if (++attempts === 1) throw new Error("write failed");
      },
    },
  });
  ui.logger.info("first");
  await expect(ui.flush()).rejects.toThrow("write failed");
  ui.logger.info("second");
  await ui.flush();
  expect(attempts).toBe(2);
});

it("writes exact raw text and standalone results to the selected stream", async () => {
  const lines: string[] = [];
  const ui = plain({
    stdout: {
      write: (text) => {
        lines.push(text);
      },
    },
  });
  await ui.raw("first");
  ui.output.println("second");
  await ui.flush();
  expect(lines.join("")).toBe("firstsecond\n");
});
