import { expect, it } from "vite-plus/test";
import { openTerminal } from "../../../scripts/test-support/terminal.ts";

it("retains raw text across live redraws without capturing it as a result", async () => {
  const term = openTerminal(new URL("./fixtures/ui-live.ts", import.meta.url), {
    env: { NO_COLOR: "1" },
  });
  await term.waitFor("Build · working");
  await term.waitFor("building files");
  term.send("p");
  await term.waitFor("[Build › Compile] building files");
  term.send("n");
  expect(await term.finish(0)).toBe("before\nbetween\nsuspended\nresult");
  expect(term.terminal.modes.mouseTrackingMode).toBe("none");
});
