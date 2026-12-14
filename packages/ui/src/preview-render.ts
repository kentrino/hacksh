// A small, local child process for the preview. Its only output is stdout.
import { setTimeout as delay } from "node:timers/promises";

for (const stage of [
  "Sampling sky",
  "Tracing ribbons",
  "Blending highlights",
  "Compositing stars",
]) {
  for (let step = 1; step <= 3; step++) {
    await delay(380);
    console.log(`${stage}  ${"━".repeat(step)}${"─".repeat(3 - step)}`);
  }
}
