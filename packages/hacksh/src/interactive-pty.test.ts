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

it("opens and closes both sections with mouse and keyboard", async () => {
  const actions = [
    ["▸ Verbose (2)", "\x1b[<0;3;5M\x1b[<0;3;5m"],
    ["\x1b[6n", "\x1b[11;1R"],
    ["debug log", "\x1b[<0;3;8M"],
    ["\x1b[6n", "\x1b[12;1R"],
    ["▸ Outputs (3)", "v"],
    ["▸ Verbose (2)", "o"],
    ['"value": 42', "\x03"],
  ] as const;
  let from = 0;
  let step = 0;
  const { code } = await run({ INTERRUPT: "1" }, (child, text) => {
    const action = actions[step];
    if (action && text.slice(from).includes(action[0])) {
      from = text.length;
      step++;
      child.write(action[1]);
    }
  });
  expect(step).toBe(actions.length);
  expect(code).toBe(130);
});

it("rewraps wide text on resize and pages into older logs", async () => {
  const terminal = new xterm.Terminal({ cols: 36, rows: 12, allowProposedApi: true });
  let offset = 0;
  let step = 0;
  const { code } = await run({ INTERRUPT: "1", HISTORY: "1" }, (child, text) => {
    const chunk = text.slice(offset);
    offset = text.length;
    terminal.write(chunk, () => {
      const lines = Array.from({ length: 12 }, (_, i) =>
        terminal.buffer.active.getLine(i + terminal.buffer.active.baseY)?.translateToString(true),
      );
      if (step === 0 && lines.some((line) => line?.includes("ready log"))) {
        step++;
        terminal.resize(30, 12);
        child.resize(30, 12);
      } else if (
        step === 1 &&
        lines.includes("│  日本語日本語日本語日本語日") &&
        lines.includes("本語")
      ) {
        step++;
        child.write("\x1b[5~");
      } else if (step === 2 && lines.some((line) => line?.includes("history 1994"))) {
        step++;
        child.write("\x03");
      }
    });
  });
  terminal.dispose();
  expect(step).toBe(3);
  expect(code).toBe(130);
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
  let step = 0;
  let from = 0;
  const { code } = await run({ CHILD_VIEW: "1" }, (child, text) => {
    const frame = text.slice(from);
    if (step === 0 && frame.includes("✓ node")) {
      expect(frame).not.toContain("▸ ✓ node");
      expect(frame).toContain("▸ Scene {1}");
      expect(frame).not.toContain("palette:");
      expect(frame).not.toContain("│  first-frame");
      step++;
      from = text.length;
      child.write("\x1b[<0;2;1M");
    } else if (step === 1 && frame.includes("palette: indigo")) {
      step++;
      from = text.length;
      child.write("\x1b[<0;2;4M");
    } else if (
      step === 2 &&
      frame.includes("│  first-frame") &&
      frame.includes("│  last-frame") &&
      frame.includes("╰─╴")
    ) {
      step++;
      child.write("\x03");
    }
  });
  expect(step).toBe(3);
  expect(code).toBe(130);
});
