import { pretty } from "../ui.ts";

const ui = pretty();
await ui.raw("before\n");
if (process.stdin.isRaw) throw new Error("raw started the live view");
const build = ui.task("Build");
build.update("working");
const child = build.task("Compile");
child.line("building files");
await new Promise<void>((resolve) => {
  const next = (key: Buffer) => {
    if (!key.toString().includes("n")) return;
    process.stdin.off("data", next);
    resolve();
  };
  process.stdin.on("data", next);
  process.stdin.pause();
});
await ui.raw("between\n", { stream: "stderr" });
child.success();
build.success();
await ui.suspend(() => {
  if (process.stdin.isRaw) throw new Error("terminal is busy");
  process.stdout.write("suspended\n");
});
ui.output.println("result");
await ui.flush({ keepLogs: false });
if (process.stdin.isRaw) throw new Error("terminal not released");
