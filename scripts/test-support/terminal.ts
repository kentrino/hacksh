import { fileURLToPath } from "node:url";
import { spawn } from "node-pty";
import xterm from "@xterm/headless";
import { expect, onTestFinished } from "vite-plus/test";

export const key = {
  down: "\x1b[B",
  enter: "\r",
  escape: "\x1b",
  backspace: "\x7f",
  cancel: "\x03",
  pageUp: "\x1b[5~",
};

interface Options {
  cols?: number;
  rows?: number;
  args?: string[];
  preload?: URL;
  env?: Record<string, string>;
  initial?: string;
}

export function openTerminal(
  entry: URL,
  { cols = 80, rows = 40, args = [], preload, env, initial }: Options = {},
) {
  const terminal = new xterm.Terminal({ cols, rows, allowProposedApi: true });
  if (initial) terminal.write(initial);
  const child = spawn(
    process.execPath,
    [...(preload ? ["--import", preload.href] : []), fileURLToPath(entry), ...args],
    {
      cols,
      rows,
      env: { PATH: process.env.PATH, ...env },
    },
  );
  let raw = "";
  let code: number | undefined;
  const response = terminal.onData((data) => {
    if (code === undefined) child.write(data);
  });
  const data = child.onData((chunk) => {
    raw += chunk;
    terminal.write(chunk);
  });
  const exit = child.onExit((event) => {
    code = event.exitCode;
  });
  onTestFinished(async () => {
    try {
      if (code === undefined) {
        child.kill("SIGKILL");
        await expect.poll(() => code, { timeout: 3000 }).toBeDefined();
      }
    } finally {
      response.dispose();
      data.dispose();
      exit.dispose();
      terminal.dispose();
    }
  });
  function lines() {
    const buffer = terminal.buffer.active;
    return Array.from(
      { length: buffer.length },
      (_, i) => buffer.getLine(i)?.translateToString(true) ?? "",
    );
  }
  const screen = () => lines().join("\n").trimEnd();
  const send = (text: string) => child.write(text);
  const waitFor = async (label: string) => {
    await expect.poll(screen, { timeout: 4000 }).toContain(label);
    const visible = lines();
    const row = visible.findIndex((line) => line.includes(label));
    return { row, column: visible[row]!.indexOf(label) };
  };
  return {
    terminal,
    screen,
    lines,
    waitFor,
    send,
    raw: () => raw,
    cursor: () => ({
      row: terminal.buffer.active.baseY + terminal.buffer.active.cursorY,
      column: terminal.buffer.active.cursorX,
    }),
    async click(this: void, label: string) {
      const { row } = await waitFor(label);
      const y = row + 1 - terminal.buffer.active.baseY;
      expect(y).toBeGreaterThan(0);
      send(`\x1b[<0;3;${y}M\x1b[<0;3;${y}m`);
    },
    resize(width: number, height: number) {
      terminal.resize(width, height);
      child.resize(width, height);
    },
    async finish(expected: number) {
      await expect.poll(() => code, { timeout: 4000 }).toBe(expected);
      // xterm queues writes. Drain the final frame before inspecting the buffer.
      await new Promise<void>((resolve) => terminal.write("", resolve));
      return screen();
    },
  };
}
