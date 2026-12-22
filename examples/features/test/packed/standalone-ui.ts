import assert from "node:assert/strict";
import { HackshError, defineCommand, runMain } from "hacksh";
import { createUI, plain, pretty, type UI } from "hacksh/ui";
import { createPlainPrinter } from "hacksh/printer";
const options = { signal: new AbortController().signal, category: ["demo"] };
const ui: UI = pretty(options);
const custom = createUI({ ...options, printer: createPlainPrinter() });
await custom.flush();
assert.equal(ui.capabilities.rich, false);
try {
  const task = ui.task("parent");
  task.task("child").skip();
  task.success();
  await ui.raw("raw text\n");
  ui.notice({ title: "diagnostic", tone: "warning" });
  await assert.rejects(
    ui.prompt.confirm({ message: "Continue?" }),
    (error: unknown) =>
      error instanceof HackshError &&
      error.detail.kind === "prompt" &&
      error.detail.reason === "non-interactive",
  );
  ui.logger.info("ready");
  ui.output.println(await ui.wait(() => "done", { message: "working" }));
} finally {
  await ui.flush();
}
const command = defineCommand({
  name: "demo",
  async run({ wait, output }) {
    output.println(await wait(() => "bound", { message: "testing" }));
  },
});
for (const renderer of [plain(options), ui]) await runMain(command, { ui: renderer, argv: [] });
