import { plain, pretty } from "../ui.ts";

const ui = process.argv.includes("--pretty") ? pretty() : plain();
try {
  ui.logger.info("Preparing");
  const targets = await ui.prompt.multiselect({
    message: "Targets?",
    options: [{ value: "web" }, { value: "api" }],
    initialValues: ["web"],
  });
  await ui.wait(() => targets.length, { message: "Building" });
  ui.output.json(targets);
  ui.logger.success("Finished");
} finally {
  await ui.flush();
}
if (process.stdin.isRaw) throw new Error("stdin left raw");
