import { setTimeout as delay } from "node:timers/promises";

for (const stage of [
  "Sampling sky",
  "Tracing ribbons",
  "Blending highlights",
  "Compositing stars",
]) {
  await delay(350);
  console.log(stage);
  if (stage === "Tracing ribbons" && process.argv.includes("--fail")) {
    console.error("Render failed: invalid ribbon geometry");
    process.exitCode = 1;
    break;
  }
}
