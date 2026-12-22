import { expect, it } from "vite-plus/test";
import { openTerminal } from "../../../scripts/test-support/terminal.ts";

it.each(["yes", "no"])(
  "shows child lines before input with terminal output processing disabled (display=%s)",
  async (display) => {
    const term = openTerminal(new URL("./fixtures/exec-input.ts", import.meta.url), {
      env: { DISPLAY_COMMAND: display, NO_COLOR: "1" },
    });
    await term.waitFor("ENTER_PASSWORD");
    await term.waitFor("first");
    expect(term.lines()).toContain("│  first");
    expect(term.lines()).toContain("│  ENTER_PASSWORD");
    term.send("ok\r");
    await term.finish(0);
    expect(term.raw().match(/ENTER_PASSWORD/g)).toHaveLength(1);
  },
);
