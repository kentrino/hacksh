import { fileURLToPath } from "node:url";
import { spawn, type IPty } from "node-pty";
import xterm from "@xterm/headless";
import { expect, it } from "vite-plus/test";

const enter = "\x1b[?1000h";
const leave = "\x1b[?1000l";
const result = 'first result\n{\n  "value": 42\n}\n';

async function run(
  options: Record<string, string> = {},
  act?: (child: IPty, output: string) => void,
) {
  const child = spawn(
    process.execPath,
    [fileURLToPath(new URL("./fixtures/interactive-cli.ts", import.meta.url))],
    {
      rows: 12,
      cols: 36,
      env: { PATH: process.env.PATH, NO_COLOR: "1", ...options },
    },
  );
  let output = "";
  let sent = false;
  const data = child.onData((chunk) => {
    output += chunk;
    act?.(child, output);
    if (!act && options.INTERRUPT && !sent && output.includes("ready log")) {
      sent = true;
      child.write("\x03");
    }
  });
  const timer = setTimeout(() => child.kill("SIGKILL"), 4000);
  try {
    const code = await new Promise<number>((resolve) =>
      child.onExit((event) => resolve(event.exitCode)),
    );
    for (const sequence of ["?1049h", "?1049l", "2J", "3J"])
      expect(output).not.toContain("\x1b[" + sequence);
    const parts = output.replaceAll("\r", "").split(leave);
    const final = parts.length > 1 ? parts.pop() : undefined;
    const screen = parts.join(leave) + (final === undefined ? "" : leave);
    if (screen.includes(enter))
      expect(screen.lastIndexOf("\x1b[?1000l")).toBeGreaterThan(screen.lastIndexOf("\x1b[?1000h"));
    return { code, screen, final, output };
  } finally {
    clearTimeout(timer);
    data.dispose();
  }
}

it("restores the screen and writes only the captured output on success", async () => {
  const { code, screen, final, output } = await run();
  const terminal = new xterm.Terminal({ cols: 36, rows: 12, allowProposedApi: true });
  await new Promise<void>((resolve) =>
    terminal.write("previous command\r\n$ hacksh\r\n" + output, resolve),
  );
  const buffer = terminal.buffer.active;
  expect(
    Array.from({ length: buffer.length }, (_, i) => buffer.getLine(i)?.translateToString(true))
      .join("\n")
      .trimEnd(),
  ).toBe("previous command\n$ hacksh\n" + result.trimEnd());
  terminal.dispose();
  expect(code).toBe(0);
  expect(screen).toContain(enter);
  expect(screen).toContain("ready log");
  expect(screen).not.toContain("debug log");
  // The PTY multiplexes Ink’s cursor restoration on stderr with stdout.
  expect(final?.replaceAll("\x1b[?25h", "")).toBe(result);
});

it("keeps diagnostics and logs at the explicit threshold after a failure", async () => {
  const { code, final } = await run({ FAIL_COMMAND: "1", INTERACTIVE_LOG_LEVEL: "debug" });
  expect(code).toBe(1);
  expect(final).toContain("debug log");
  expect(final).not.toContain("trace log");
  expect(final).toContain("ready log");
  expect(final).toContain("command failed");
  expect(final).toContain(result);
});

it("restores the screen on Ctrl+C", async () => {
  const { code, final } = await run({ INTERRUPT: "1" });
  expect(code).toBe(130);
  expect(final).toContain("ready log");
});

it("retains the ordinary printer on CI even with all streams on a TTY", async () => {
  const { code, screen } = await run({ CI: "1" });
  expect(code).toBe(0);
  expect(screen).not.toContain(enter);
  expect(screen).toContain("ready log");
  expect(screen).toContain(result);
});

it("restores the terminal and replays output on process.exit", async () => {
  const { code, final } = await run({ EARLY_EXIT: "1" });
  expect(code).toBe(0);
  expect(final?.replaceAll("\x1b[?25h", "")).toBe(result);
});

it("shows context around waits and prompts and yields to inherited stdio", async () => {
  let sent = false;
  const { code, screen, final } = await run({ PROMPT: "1" }, (child, text) => {
    if (!sent && text.includes("Continue?")) {
      sent = true;
      child.write("y\r");
    }
  });
  expect(code).toBe(0);
  expect(screen).toContain("during wait");
  expect(screen.split("Continue?")[0]).toContain("ready log");
  expect(screen.split("inherited output")[0]).toContain(leave);
  expect(screen).toContain("inherited output");
  expect(final).toContain(result);
});

// Drive the live viewport, including cursor-position replies. Ink may redraw
// just part of a line or split a frame across multiple PTY writes.
async function interact(
  options: Record<string, string>,
  steps: ((lines: string[], child: IPty, terminal: xterm.Terminal) => boolean)[],
) {
  const terminal = new xterm.Terminal({ cols: 36, rows: 12, allowProposedApi: true });
  let offset = 0;
  let step = 0;
  let reply: { dispose(): void } | undefined;
  try {
    const { code } = await run(options, (child, text) => {
      reply ??= terminal.onData((data) => child.write(data));
      const chunk = text.slice(offset);
      offset = text.length;
      terminal.write(chunk, () => {
        const buffer = terminal.buffer.active;
        const lines = Array.from(
          { length: terminal.rows },
          (_, i) => buffer.getLine(buffer.baseY + i)?.translateToString(true) ?? "",
        );
        if (steps[step]?.(lines, child, terminal)) step++;
      });
    });
    expect(step).toBe(steps.length);
    expect(code).toBe(130);
  } finally {
    reply?.dispose();
    terminal.dispose();
  }
}

function clickRow(lines: string[], child: IPty, label: string) {
  const row = lines.findIndex((line) => line.includes(label)) + 1;
  if (!row) return false;
  child.write(`\x1b[<0;2;${row}M\x1b[<0;2;${row}m`);
  return true;
}

it("opens and closes both sections with mouse and keyboard", async () => {
  await interact({ INTERRUPT: "1" }, [
    (lines, child) =>
      lines.some((line) => line.includes('"value": 42')) && clickRow(lines, child, "Verbose"),
    (lines, child) =>
      lines.some((line) => line.includes("debug log")) && clickRow(lines, child, "Outputs"),
    (lines, child) => {
      if (lines.some((line) => line.includes('"value": 42'))) return false;
      child.write("v");
      return true;
    },
    (lines, child) => {
      if (lines.some((line) => line.includes("debug log"))) return false;
      child.write("o");
      return true;
    },
    (lines, child) => {
      if (!lines.some((line) => line.includes('"value": 42'))) return false;
      child.write("\x03");
      return true;
    },
  ]);
});

it("rewraps wide text on resize and pages into older logs", async () => {
  await interact({ INTERRUPT: "1", HISTORY: "1" }, [
    (lines, child, terminal) => {
      if (!lines.some((line) => line.includes("ready log"))) return false;
      terminal.resize(30, 12);
      child.resize(30, 12);
      return true;
    },
    (lines, child) => {
      const parts = lines.map((line) => line.match(/[日本語]+/u)?.[0]).filter(Boolean);
      if (parts.length < 2 || parts.join("") !== "日本語".repeat(10)) return false;
      child.write("\x1b[5~");
      return true;
    },
    (lines, child) => {
      if (
        !lines.some((line) => /history 19\d\d/u.test(line)) ||
        lines.some((line) => line.includes("ready log"))
      )
        return false;
      child.write("\x03");
      return true;
    },
  ]);
});

it("filters mouse reports across the run view, wait and prompt reads while preserving keys", async () => {
  const actions = [
    ["ready log", "\x1b[<0;"],
    ["loading", "3;7M\x1b[<0;3;7m"],
    ["Name?", "日\x1b[<64;"],
    ["Proceed?", "\x1b[<0;3;7my\r"],
  ];
  const { code, final } = await run({ MOUSE: "1" }, (child, text) => {
    const action = actions[0];
    if (!action || !text.includes(action[0]!)) return;
    actions.shift();
    child.write(action[1]!);
    if (action[0] === "Name?") setTimeout(() => child.write("3;7M本\r"), 30);
  });
  expect(code).toBe(0);
  expect(final).toContain("Answer=日本");
});

it("still cancels an interactive prompt on Escape", async () => {
  let sent = false;
  const { code } = await run({ PROMPT: "1" }, (child, text) => {
    if (!sent && text.includes("Continue?")) {
      sent = true;
      child.write("\x1b");
    }
  });
  expect(code).toBe(130);
});

it("discloses info properties and child history after command completion", async () => {
  await interact({ CHILD_VIEW: "1" }, [
    (lines, child) =>
      lines.some((line) => line.includes("child finished")) && clickRow(lines, child, "Scene"),
    (lines, child) =>
      lines.some((line) => line.includes("indigo")) && clickRow(lines, child, "node"),
    (lines, child) => {
      if (
        !["first-frame", "last-frame"].every((label) => lines.some((line) => line.endsWith(label)))
      )
        return false;
      child.write("\x03");
      return true;
    },
  ]);
});

async function runInlineSelectPrinter(argv: string[]) {
  const indexUrl = new URL("./index.ts", import.meta.url).href;
  const printerUrl = new URL("./printer-api.ts", import.meta.url).href;
  const script = `
    import { setTimeout } from "node:timers/promises";
    import { z } from "zod";
    import { defineCommand, runMain } from ${JSON.stringify(indexUrl)};
    import { createPrettyPrinter } from ${JSON.stringify(printerUrl)};

    const cli = defineCommand({
      name: "pty-select",
      args: z.object({ ascii: z.boolean().default(false) }),
      async run({ logger, output }) {
        logger.success("ready");
        output.println("done");
        await setTimeout(100);
      },
    });

    await runMain(cli, {
      argv: process.argv.slice(1),
      selectPrinter: ({ rootArgs }) =>
        rootArgs.ascii ? createPrettyPrinter({ symbols: "ascii" }) : undefined,
    });
  `;
  const child = spawn(process.execPath, ["--input-type=module", "-e", script, "--", ...argv], {
    rows: 12,
    cols: 40,
    env: { PATH: process.env.PATH, NO_COLOR: "1" },
  });
  let output = "";
  const data = child.onData((chunk) => {
    output += chunk;
  });
  const timer = setTimeout(() => child.kill("SIGKILL"), 4000);
  try {
    const code = await new Promise<number>((resolve) =>
      child.onExit((event) => resolve(event.exitCode)),
    );
    const parts = output.replaceAll("\r", "").split(leave);
    const final = parts.length > 1 ? parts.pop() : undefined;
    const screen = parts.join(leave) + (final === undefined ? "" : leave);
    return { code, screen, final, output: output.replaceAll("\r", "") };
  } finally {
    clearTimeout(timer);
    data.dispose();
  }
}

it("keeps interactive mode when selectPrinter returns undefined and disables it when a custom printer is returned", async () => {
  const auto = await runInlineSelectPrinter([]);
  expect(auto.code).toBe(0);
  expect(auto.screen).toContain(enter);
  expect(auto.final?.replaceAll("\x1b[?25h", "")).toBe("done\n");

  const custom = await runInlineSelectPrinter(["--ascii=1"]);
  expect(custom.code).toBe(0);
  expect(custom.output).not.toContain(enter);
  expect(custom.output).toContain("+  [pty-select] ready");
  expect(custom.output).toContain("done");
});
