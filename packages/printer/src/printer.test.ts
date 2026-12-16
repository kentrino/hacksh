import { styleText } from "node:util";
import xterm from "@xterm/headless";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import {
  createPrettyPrinter,
  resolveTerminalMode,
  type AutocompletePromptState,
  type PrintEvent,
  type WaitState,
} from "./index.ts";

function memoryWriters() {
  const stdout: string[] = [];
  const stderr: string[] = [];
  return {
    stdout,
    stderr,
    writers: {
      stdout: { write: (value: string) => void stdout.push(value) },
      stderr: { write: (value: string) => void stderr.push(value) },
    },
  };
}

async function terminalLines(chunks: readonly string[], columns = 80): Promise<string[]> {
  const screen = new xterm.Terminal({
    cols: columns,
    rows: 30,
    convertEol: true,
    allowProposedApi: true,
  });
  try {
    await new Promise<void>((resolve) => screen.write(chunks.join(""), resolve));
    const buffer = screen.buffer.active;
    const lines = Array.from(
      { length: buffer.length },
      (_, row) => buffer.getLine(row)?.translateToString(true) ?? "",
    );
    while (lines.at(-1) === "") lines.pop();
    return lines;
  } finally {
    screen.dispose();
  }
}

function effectiveTerminalLines(chunks: readonly string[]): string[] {
  const lines = [""];
  let row = 0;
  const input = chunks.join("");
  for (let index = 0; index < input.length;) {
    if (input.startsWith("\u001b[1A", index)) {
      row = Math.max(0, row - 1);
      index += 4;
    } else if (input.startsWith("\u001b[2K", index)) {
      lines[row] = "";
      index += 4;
    } else if (input[index] === "\n") {
      row += 1;
      lines[row] ??= "";
      index += 1;
    } else {
      lines[row] = `${lines[row]}${input[index]}`;
      index += 1;
    }
  }
  while (lines.length > 1 && lines.at(-1) === "") lines.pop();
  return lines;
}

function sharedTerminal() {
  const chunks: string[] = [];
  const write = (value: string) => void chunks.push(value);
  return { chunks, writers: { stdout: { write }, stderr: { write } } };
}

const noColor = { stdout: false, stderr: false };
const allColor = { stdout: true, stderr: true };

describe("terminal mode", () => {
  it.each([
    ["outside CI on terminals", {}, [true, true, true], [true, allColor]],
    ["in CI", { CI: "1" }, [true, true, true], [false, noColor, "ci"]],
    ["with non-empty false CI", { CI: "false" }, [true, true, true], [false, noColor, "ci"]],
    [
      "with stdout through a pipe",
      {},
      [true, false, true],
      [true, { stdout: false, stderr: true }],
    ],
    [
      "with stderr redirected",
      {},
      [true, true, false],
      [false, { stdout: true, stderr: false }, "stderr-not-tty"],
    ],
    ["with empty NO_COLOR", { NO_COLOR: "" }, [true, true, true], [true, allColor]],
    ["with non-empty NO_COLOR", { NO_COLOR: "1" }, [true, true, true], [true, noColor]],
    ["when input is not a TTY", {}, [false, true, true], [false, allColor, "stdin-not-tty"]],
    [
      "when neither input nor stderr is a TTY",
      {},
      [false, true, false],
      [false, { stdout: true, stderr: false }, "stdin-not-tty"],
    ],
    ["in CI with no TTY at all", { CI: "1" }, [false, false, false], [false, noColor, "ci"]],
    [
      "in CI with a TTY stderr and a pipe on stdout",
      { CI: "1" },
      [true, false, true],
      [false, noColor, "ci"],
    ],
  ] as const)("resolves %s", (_name, env, ttys, expected) => {
    const [stdinIsTTY, stdoutIsTTY, stderrIsTTY] = ttys;
    const [interactive, color, nonInteractiveReason] = expected;
    expect(resolveTerminalMode({ env, stdinIsTTY, stdoutIsTTY, stderrIsTTY })).toStrictEqual({
      interactive,
      ...(nonInteractiveReason === undefined ? {} : { nonInteractiveReason }),
      color,
    });
  });

  it("treats environment access denied by a host runtime as unavailable", () => {
    const env = new Proxy(
      {},
      {
        get() {
          throw new Error("permission denied");
        },
      },
    );

    expect(
      resolveTerminalMode({
        env,
        stdinIsTTY: true,
        stdoutIsTTY: true,
        stderrIsTTY: true,
      }),
    ).toEqual({ interactive: true, color: allColor });
  });
});

describe("pretty printer defaults", () => {
  const saved = { CI: process.env.CI, NO_COLOR: process.env.NO_COLOR };

  function setEnv(env: { CI?: string; NO_COLOR?: string }) {
    for (const key of ["CI", "NO_COLOR"] as const) {
      if (env[key] === undefined) delete process.env[key];
      else process.env[key] = env[key];
    }
  }

  afterEach(() => {
    setEnv(saved);
    vi.restoreAllMocks();
  });

  function ttyWriters(stdoutIsTTY: boolean, stderrIsTTY: boolean) {
    const stdout: string[] = [];
    const stderr: string[] = [];
    return {
      stdout,
      stderr,
      writers: {
        stdout: { isTTY: stdoutIsTTY, write: (value: string) => void stdout.push(value) },
        stderr: { isTTY: stderrIsTTY, write: (value: string) => void stderr.push(value) },
      },
    };
  }

  it("colors only the streams that are TTYs when color is omitted", () => {
    setEnv({});
    const tty = ttyWriters(true, true);
    const piped = ttyWriters(true, false);
    const plain = memoryWriters();
    for (const output of [tty, piped, plain]) {
      void createPrettyPrinter(output.writers).print({
        type: "exec-output",
        stream: "stdout",
        text: "hi",
      });
    }
    expect(tty.stderr.join("")).toContain("\u001b[");
    expect(piped.stderr).toEqual(["│  hi\n"]);
    expect(plain.stderr).toEqual(["│  hi\n"]);
  });

  it.each([
    ["NO_COLOR", { NO_COLOR: "1" }],
    ["CI", { CI: "1" }],
  ] as const)("disables automatic color under %s", (_name, env) => {
    setEnv(env);
    const output = ttyWriters(true, true);
    void createPrettyPrinter(output.writers).print({
      type: "exec-output",
      stream: "stdout",
      text: "hi",
    });
    expect(output.stderr).toEqual(["│  hi\n"]);
  });

  it("writes through the console when both streams are omitted", () => {
    setEnv({ NO_COLOR: "1" });
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const write = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    const printer = createPrettyPrinter();
    void printer.print({ type: "output", kind: "text", text: "done\n" });
    void printer.print({ type: "output", kind: "text", text: "partial" });
    void printer.print({ type: "exec-output", stream: "stdout", text: "hi" });
    expect(log.mock.calls).toEqual([["done"]]);
    expect(write.mock.calls).toEqual([["partial"]]);
    expect(error.mock.calls).toEqual([["│  hi"]]);
  });

  it("writes the omitted stream directly when only one stream is given", () => {
    setEnv({ NO_COLOR: "1" });
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const write = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    const stdout: string[] = [];
    const printer = createPrettyPrinter({ stdout: { write: (text) => void stdout.push(text) } });
    void printer.print({ type: "exec-output", stream: "stdout", text: "hi" });
    expect(write.mock.calls).toEqual([["│  hi\n"]]);
    expect(error).not.toHaveBeenCalled();
  });
});

describe("pretty printer", () => {
  it.each([
    ["unicode", "│", "⠋", "⠙"],
    ["ascii", "|", "|", "/"],
  ] as const)(
    "animates wait at the rail and clears interrupt echo with symbols=%s",
    async (symbols, rail, first, second) => {
      const output = sharedTerminal();
      const printer = createPrettyPrinter({ color: false, symbols, ...output.writers });
      const prompt: WaitState = {
        message: "Loading",
        status: "active",
        frame: 0,
      };
      void printer.print({ type: "wait", wait: prompt });
      expect(await terminalLines(output.chunks)).toEqual([`${first}  Loading`]);
      void printer.print({ type: "wait", wait: { ...prompt, frame: 1 } });
      expect(await terminalLines(output.chunks)).toEqual([`${second}  Loading`]);
      output.chunks.push("^C");
      void printer.print({ type: "wait", wait: { ...prompt, status: "closed" } });
      void printer.print({ type: "output", kind: "text", text: "after\n" });
      expect(await terminalLines(output.chunks)).toEqual([
        `${symbols === "unicode" ? "✔" : "+"}  Loading`,
        "after",
      ]);
    },
  );

  it("preserves logs and complete, partial, and JSON output between wait frames", () => {
    const output = sharedTerminal();
    const printer = createPrettyPrinter({ color: false, symbols: "unicode", ...output.writers });
    const prompt: WaitState = {
      message: "Loading",
      status: "active",
      frame: 0,
    };
    void printer.print({ type: "wait", wait: prompt });
    void printer.print({
      type: "log",
      record: {
        kind: "message",
        level: "info",
        category: [],
        message: "background update",
        rawMessage: "background update",
        timestamp: 1,
        properties: {},
      },
    });
    expect(effectiveTerminalLines(output.chunks)).toEqual(["●  background update", "⠋  Loading"]);
    void printer.print({ type: "output", kind: "text", text: "complete\n" });
    void printer.print({ type: "output", kind: "text", text: "partial" });
    void printer.print({ type: "wait", wait: { ...prompt, frame: 1 } });
    void printer.print({ type: "output", kind: "json", data: { ready: true } });
    void printer.print({ type: "wait", wait: { ...prompt, status: "closed" } });
    expect(effectiveTerminalLines(output.chunks)).toEqual([
      "●  background update",
      "complete",
      "partial",
      "{",
      '  "ready": true',
      "}",
      "✔  Loading",
    ]);
  });

  it.each([
    ["wrapped", "abcdefghijklm", 8],
    ["multiline wide", "abcdefghijklm\n界界界界界", 10],
    ["combining", "a\u0301".repeat(10), 8],
  ] as const)(
    "clears every %s wait row before drawing a shorter frame",
    async (_name, message, columns) => {
      const output = memoryWriters();
      const printer = createPrettyPrinter({
        color: false,
        symbols: "unicode",
        stdout: output.writers.stdout,
        stderr: { ...output.writers.stderr, columns },
      });
      const prompt: WaitState = {
        message,
        status: "active",
        frame: 0,
      };
      void printer.print({ type: "wait", wait: prompt });
      void printer.print({ type: "wait", wait: { ...prompt, message: "ok", frame: 1 } });
      expect(await terminalLines(output.stderr, columns)).toEqual(["⠙  ok"]);
      void printer.print({
        type: "wait",
        wait: { ...prompt, status: "closed", end: "vanish" },
      });
      expect(await terminalLines(output.stderr, columns)).toEqual([]);
    },
  );

  it.each([
    ["unicode", "│"],
    ["ascii", "|"],
  ] as const)(
    "renders child output gray inside the bar on stderr with symbols=%s",
    async (symbols, bar) => {
      const output = memoryWriters();
      const printer = createPrettyPrinter({ color: false, symbols, ...output.writers });
      void printer.print({ type: "exec-output", stream: "stdout", text: "one" });
      void printer.print({ type: "exec-output", stream: "stderr", text: "" });
      void printer.print({ type: "exec-output", stream: "stderr", text: "two" });
      expect(output.stdout).toEqual([]);
      expect(await terminalLines(output.stderr)).toEqual([`${bar}  one`, bar, `${bar}  two`]);
    },
  );

  it("colors the bar and the text of child output gray", () => {
    const output = memoryWriters();
    const printer = createPrettyPrinter({ color: true, symbols: "unicode", ...output.writers });
    void printer.print({ type: "exec-output", stream: "stdout", text: "hi" });
    expect(output.stderr.join("")).toBe(
      `${styleText("gray", "│", { validateStream: false })}  ${styleText("gray", "hi", { validateStream: false })}\n`,
    );
  });

  it("draws child output above an animating wait without debris", async () => {
    const output = sharedTerminal();
    const printer = createPrettyPrinter({ color: false, symbols: "unicode", ...output.writers });
    const prompt: WaitState = {
      message: "Working",
      status: "active",
      frame: 0,
    };
    void printer.print({ type: "wait", wait: prompt });
    void printer.print({ type: "exec-output", stream: "stdout", text: "line 1" });
    void printer.print({ type: "wait", wait: { ...prompt, frame: 1 } });
    void printer.print({ type: "exec-output", stream: "stderr", text: "line 2" });
    expect(await terminalLines(output.chunks)).toEqual(["│  line 1", "│  line 2", "⠙  Working"]);
    void printer.print({ type: "wait", wait: { ...prompt, status: "closed" } });
    expect(await terminalLines(output.chunks)).toEqual(["│  line 1", "│  line 2", "✔  Working"]);
  });

  it("settles an animated wait into one completion line by default", async () => {
    const output = sharedTerminal();
    const printer = createPrettyPrinter({ color: false, symbols: "unicode", ...output.writers });
    const prompt: WaitState = {
      message: "Loading",
      status: "active",
      frame: 0,
    };
    void printer.print({ type: "wait", wait: prompt });
    void printer.print({ type: "wait", wait: { ...prompt, status: "closed" } });
    void printer.print({ type: "output", kind: "text", text: "after\n" });
    expect(await terminalLines(output.chunks)).toEqual(["✔  Loading", "after"]);
  });

  it("uses the ascii success mark for a completion line", async () => {
    const output = sharedTerminal();
    const printer = createPrettyPrinter({ color: false, symbols: "ascii", ...output.writers });
    const prompt: WaitState = {
      message: "Loading",
      status: "active",
      frame: 0,
    };
    void printer.print({ type: "wait", wait: prompt });
    void printer.print({ type: "wait", wait: { ...prompt, status: "closed", end: "done" } });
    expect(await terminalLines(output.chunks)).toEqual(["+  Loading"]);
  });

  it.each([
    ["unicode", "✖"],
    ["ascii", "X"],
  ] as const)(
    "settles a failed wait into a failure line with symbols=%s",
    async (symbols, mark) => {
      const output = sharedTerminal();
      const printer = createPrettyPrinter({ color: false, symbols, ...output.writers });
      const prompt: WaitState = {
        message: "Uploading",
        status: "active",
        frame: 0,
      };
      void printer.print({ type: "wait", wait: prompt });
      void printer.print({ type: "wait", wait: { ...prompt, status: "closed", failed: true } });
      void printer.print({ type: "output", kind: "text", text: "after\n" });
      expect(await terminalLines(output.chunks)).toEqual([`${mark}  Uploading`, "after"]);
    },
  );

  it("keeps the bar on continuation lines of a failure line", async () => {
    const output = sharedTerminal();
    const printer = createPrettyPrinter({ color: false, symbols: "unicode", ...output.writers });
    const prompt: WaitState = {
      message: "Uploading\nreport.pdf",
      status: "active",
      frame: 0,
    };
    void printer.print({ type: "wait", wait: prompt });
    void printer.print({ type: "wait", wait: { ...prompt, status: "closed", failed: true } });
    expect(await terminalLines(output.chunks)).toEqual(["✖  Uploading", "│  report.pdf"]);
  });

  it("erases a failed wait that asked to vanish", async () => {
    const output = sharedTerminal();
    const printer = createPrettyPrinter({ color: false, symbols: "unicode", ...output.writers });
    const prompt: WaitState = { message: "Typing", status: "active", frame: 0 };
    void printer.print({ type: "output", kind: "text", text: "before\n" });
    void printer.print({ type: "wait", wait: prompt });
    void printer.print({
      type: "wait",
      wait: { ...prompt, status: "closed", end: "vanish", failed: true },
    });
    expect(await terminalLines(output.chunks)).toEqual(["before"]);
  });

  it("shows the failure line once, above the error that follows it", async () => {
    const output = sharedTerminal();
    const printer = createPrettyPrinter({ color: false, symbols: "unicode", ...output.writers });
    const prompt: WaitState = {
      message: "Uploading",
      status: "active",
      frame: 0,
    };
    void printer.print({ type: "wait", wait: prompt });
    void printer.print({ type: "wait", wait: { ...prompt, status: "closed", failed: true } });
    void printer.print({
      type: "error",
      error: { kind: "error", name: "Error", message: "failed" },
    });
    expect(await terminalLines(output.chunks)).toEqual(["✖  Uploading", "■  failed"]);
  });

  it("leaves nothing behind when an animated wait vanishes", async () => {
    const output = sharedTerminal();
    const printer = createPrettyPrinter({ color: false, symbols: "unicode", ...output.writers });
    const prompt: WaitState = { message: "Typing", status: "active", frame: 0 };
    void printer.print({ type: "output", kind: "text", text: "before\n" });
    void printer.print({ type: "wait", wait: prompt });
    void printer.print({ type: "wait", wait: { ...prompt, status: "closed", end: "vanish" } });
    void printer.print({ type: "output", kind: "text", text: "after\n" });
    expect(await terminalLines(output.chunks)).toEqual(["before", "after"]);
  });

  it("restores the rail once when an error removes an animated wait", async () => {
    const output = sharedTerminal();
    const printer = createPrettyPrinter({ color: false, symbols: "unicode", ...output.writers });
    const prompt: WaitState = {
      message: "Loading",
      status: "active",
      frame: 0,
    };
    void printer.print({ type: "wait", wait: prompt });
    void printer.print({
      type: "error",
      error: { kind: "error", name: "Error", message: "failed" },
    });
    expect(await terminalLines(output.chunks)).toEqual(["│", "■  failed"]);
    void printer.print({ type: "wait", wait: { ...prompt, status: "closed" } });
    void printer.print({ type: "output", kind: "text", text: "after\n" });
    expect(await terminalLines(output.chunks)).toEqual(["│", "■  failed", "after"]);
  });

  it.each([
    ["unicode", "│", "●"],
    ["ascii", "|", "i"],
  ] as const)(
    "prints static waits without retaining a frame or emitting ANSI with symbols=%s",
    (symbols, rail, mark) => {
      const output = sharedTerminal();
      const printer = createPrettyPrinter({ color: false, symbols, ...output.writers });
      const prompt: WaitState = {
        message: "データ取得中\nReceiving data",
        status: "active",
      };
      void printer.print({ type: "wait", wait: prompt });
      void printer.print({
        type: "log",
        record: {
          kind: "message",
          level: "info",
          category: [],
          message: "working",
          rawMessage: "working",
          timestamp: 1,
          properties: {},
        },
      });
      void printer.print({ type: "output", kind: "text", text: "partial" });
      void printer.print({ type: "wait", wait: { ...prompt, status: "closed" } });
      void printer.print({ type: "output", kind: "text", text: " tail\n" });
      expect(output.chunks).toEqual([
        `${rail}  データ取得中\n${rail}  Receiving data\n`,
        `${mark}  working\n`,
        "partial",
        " tail\n",
      ]);
      expect(output.chunks.join("")).not.toContain("\u001b");
    },
  );

  it("renders autocomplete phases and restores its query cursor after interleaved output", () => {
    const output = sharedTerminal();
    const printer = createPrettyPrinter({ color: false, symbols: "unicode", ...output.writers });
    const prompt: AutocompletePromptState = {
      kind: "autocomplete",
      message: "Language",
      status: "active",
      query: "",
      placeholder: "Type to filter…",
      phase: "input",
      choices: [{ value: "rust", label: "Rust", hint: "Systems", selected: false }],
    };
    void printer.print({ type: "prompt", prompt });
    const inputFrame = output.chunks[0]!;
    expect(inputFrame).toBe(
      "?  Language\n│  > Type to filter… \n│\n│    Rust — Systems\n│\n" +
        "│  INPUT · type to filter · ↓ select · Esc cancel\n\u001b[5A\u001b[6G\u001b[?25h",
    );
    const erase = "\u001b[?25l\u001b[1A\r\u001b[0J";
    void printer.print({
      type: "log",
      record: {
        kind: "message",
        level: "info",
        category: [],
        message: "still working",
        rawMessage: "still working",
        timestamp: 1,
        properties: {},
      },
    });
    expect(output.chunks.slice(1)).toEqual([erase, "●  still working\n", inputFrame]);
    void printer.print({ type: "output", kind: "text", text: "result\n" });
    expect(output.chunks.slice(-3)).toEqual([erase, "result\n", inputFrame]);
    void printer.print({ type: "output", kind: "text", text: "partial" });
    expect(output.chunks.slice(-3)).toEqual([erase, "partial", `\n${inputFrame}`]);

    const selected: AutocompletePromptState = {
      ...prompt,
      phase: "select",
      value: "rust",
      choices: [{ ...prompt.choices[0]!, selected: true }],
    };
    void printer.print({ type: "prompt", prompt: selected });
    const selectedFrame = output.chunks.at(-1)!.slice(erase.length);
    expect(selectedFrame).toContain("│    Type to filter… \n│\n│  > Rust — Systems");
    expect(selectedFrame).toContain("SELECT · ↑/↓ move · Enter choose · Esc edit");
    expect(selectedFrame.endsWith("\u001b[6G\u001b[?25l")).toBe(true);
    void printer.print({ type: "output", kind: "text", text: "selected\n" });
    expect(output.chunks.slice(-3)).toEqual([erase, "selected\n", selectedFrame]);
    void printer.print({ type: "prompt", prompt: { ...selected, status: "submitted" } });
    expect(output.chunks.at(-1)).toBe(`${erase}\u001b[?25h✔  Language: Rust\n`);
    void printer.print({ type: "output", kind: "text", text: "done" });
    expect(output.chunks.at(-1)).toBe("done");
  });

  it.each([
    ["Japanese query", 80, "日本", 1, 10],
    ["Japanese query at the margin", 9, "日本", 2, 1],
    ["fullwidth before the margin", 10, "abcd界", 2, 3],
    ["pending wrap at the margin", 10, "abcde", 2, 1],
    ["combining and emoji graphemes", 80, "a\u0301👨‍👩‍👧‍👦🇯🇵1️⃣", 1, 13],
    ["multiline wrapped header", 10, "x", 4, 7],
  ] as const)("anchors autocomplete for %s", (name, columns, query, row, column) => {
    const output = memoryWriters();
    const printer = createPrettyPrinter({
      color: true,
      symbols: "unicode",
      stdout: output.writers.stdout,
      stderr: { ...output.writers.stderr, columns },
    });
    const prompt: AutocompletePromptState = {
      kind: "autocomplete",
      message: name === "multiline wrapped header" ? "Long title here\nAnother long title" : "Pick",
      status: "active",
      phase: "input",
      query,
      choices: [],
    };
    void printer.print({ type: "prompt", prompt });
    expect(output.stderr[0]).toContain("No matches. Keep typing or backspace.");
    expect(output.stderr[0]!.endsWith(`\u001b[${column}G\u001b[?25h`)).toBe(true);
    void printer.print({ type: "prompt", prompt: { ...prompt, status: "closed" } });
    expect(output.stderr[1]).toBe(`\u001b[?25l\u001b[${row}A\r\u001b[0J\u001b[?25h`);
  });

  it("restores a hidden autocomplete cursor when an error removes its frame", () => {
    const output = sharedTerminal();
    const printer = createPrettyPrinter({ color: false, symbols: "ascii", ...output.writers });
    void printer.print({
      type: "prompt",
      prompt: {
        kind: "autocomplete",
        message: "Language",
        status: "active",
        phase: "select",
        query: "r",
        value: "rust",
        choices: [{ value: "rust", label: "Rust", selected: true }],
      },
    });
    expect(output.chunks[0]).toContain("|    r \n|\n|  > Rust");
    expect(output.chunks[0]!.endsWith("\u001b[?25l")).toBe(true);
    void printer.print({
      type: "error",
      error: { kind: "error", name: "Error", message: "failed" },
    });
    expect(output.chunks.slice(-2)).toEqual([
      "\u001b[?25l\u001b[1A\r\u001b[0J\u001b[?25h",
      "x  failed\n",
    ]);
    void printer.print({ type: "output", kind: "text", text: "after\n" });
    expect(output.chunks.at(-1)).toBe("after\n");
  });

  it("redraws select, confirm, and text states in place and collapses submitted results", async () => {
    const output = memoryWriters();
    const printer = createPrettyPrinter({ color: false, symbols: "unicode", ...output.writers });
    const events: PrintEvent[] = [
      {
        type: "prompt",
        prompt: {
          kind: "select",
          message: "Environment",
          status: "active",
          value: "staging",
          choices: [
            { value: "staging", label: "Staging", selected: true },
            { value: "production", label: "Production", selected: false },
          ],
        },
      },
      {
        type: "prompt",
        prompt: {
          kind: "select",
          message: "Environment",
          status: "submitted",
          value: "production",
          choices: [
            { value: "staging", label: "Staging", selected: false },
            { value: "production", label: "Production", selected: true },
          ],
        },
      },
      {
        type: "prompt",
        prompt: {
          kind: "confirm",
          message: "Continue?",
          status: "active",
          value: false,
          defaultValue: false,
        },
      },
      {
        type: "prompt",
        prompt: { kind: "confirm", message: "Continue?", status: "submitted", value: true },
      },
      {
        type: "prompt",
        prompt: {
          kind: "text",
          message: "Name",
          status: "active",
          value: "",
          placeholder: "release",
        },
      },
      {
        type: "prompt",
        prompt: {
          kind: "text",
          message: "Name",
          status: "error",
          value: "x",
          placeholder: "release",
          error: "Too short",
        },
      },
      {
        type: "prompt",
        prompt: { kind: "text", message: "Name", status: "submitted", value: "fox" },
      },
    ];
    for (const event of events) void printer.print(event);

    expect(output.stdout).toEqual([]);
    expect(output.stderr.join("")).toContain("\u001b[1A\u001b[2K");
    expect(await terminalLines(output.stderr)).toEqual([
      "✔  Environment: Production",
      "✔  Continue?: Yes",
      "✔  Name: fox",
    ]);
  });

  it("renders confirm with underlined mnemonics, select with hints, and text with cursor and validation error", () => {
    const colorOut = memoryWriters();
    const colorPrinter = createPrettyPrinter({
      color: true,
      symbols: "unicode",
      ...colorOut.writers,
    });
    void colorPrinter.print({
      type: "prompt",
      prompt: { kind: "confirm", message: "Deploy?", status: "active", value: false },
    });
    expect(colorOut.stderr[0]).toContain("\u001b[4mY\u001b[24m");
    expect(colorOut.stderr[0]).toContain("\u001b[4mN\u001b[24m");
    expect(colorOut.stderr[0]).toContain("←/→ switch · y/n choose · Enter confirm · Esc cancel");

    const asciiOut = memoryWriters();
    const asciiPrinter = createPrettyPrinter({
      color: false,
      symbols: "ascii",
      ...asciiOut.writers,
    });
    void asciiPrinter.print({
      type: "prompt",
      prompt: { kind: "confirm", message: "Deploy?", status: "active", value: true },
    });
    expect(asciiOut.stderr[0]).toBe(
      "?  Deploy?\n|  * Yes   o No\n|\n|  ←/→ switch · y/n choose · Enter confirm · Esc cancel\n",
    );

    const textOut = memoryWriters();
    const textPrinter = createPrettyPrinter({
      color: false,
      symbols: "unicode",
      ...textOut.writers,
    });
    void textPrinter.print({
      type: "prompt",
      prompt: {
        kind: "text",
        message: "Release note",
        status: "error",
        value: "ab",
        placeholder: "at least 3 chars",
        error: "Too short",
      },
    });
    expect(textOut.stderr[0]).toBe(
      "?  Release note\n│  > ab \n│  ▲ Too short\n│\n│  type to edit · Enter submit · Esc cancel\n" +
        "\u001b[4A\u001b[8G\u001b[?25h",
    );
  });

  it("removes and redraws an active prompt around interleaved logs", () => {
    const output = sharedTerminal();
    const printer = createPrettyPrinter({ color: false, symbols: "unicode", ...output.writers });
    void printer.print({
      type: "prompt",
      prompt: { kind: "confirm", message: "Continue?", status: "active", value: false },
    });
    void printer.print({
      type: "log",
      record: {
        level: "info",
        kind: "message",
        category: [],
        message: "background update",
        rawMessage: "background update",
        properties: {},
        timestamp: 1,
      },
    });
    void printer.print({
      type: "prompt",
      prompt: { kind: "confirm", message: "Continue?", status: "submitted", value: true },
    });

    expect(effectiveTerminalLines(output.chunks)).toEqual([
      "●  background update",
      "✔  Continue?: Yes",
    ]);
  });

  it("removes and redraws an active prompt around command output", () => {
    const output = sharedTerminal();
    const printer = createPrettyPrinter({ color: false, symbols: "unicode", ...output.writers });
    void printer.print({
      type: "prompt",
      prompt: { kind: "confirm", message: "Continue?", status: "active", value: false },
    });
    void printer.print({ type: "output", kind: "text", text: "result\n" });
    void printer.print({
      type: "prompt",
      prompt: { kind: "confirm", message: "Continue?", status: "submitted", value: true },
    });

    expect(effectiveTerminalLines(output.chunks)).toEqual(["result", "✔  Continue?: Yes"]);
  });

  it("writes command output undecorated: text as given and JSON indented", () => {
    const output = memoryWriters();
    const printer = createPrettyPrinter({ color: true, symbols: "unicode", ...output.writers });
    void printer.print({ type: "output", kind: "text", text: "a\tb" });
    void printer.print({ type: "output", kind: "text", text: "\n" });
    void printer.print({ type: "output", kind: "json", data: { n: 1n, list: [1] } });

    expect(output.stdout).toEqual(["a\tb", "\n", '{\n  "n": "1",\n  "list": [\n    1\n  ]\n}\n']);
    expect(output.stderr).toEqual([]);
  });

  it("colors each stream by its own flag", () => {
    const output = memoryWriters();
    const printer = createPrettyPrinter({
      color: { stdout: false, stderr: true },
      symbols: "unicode",
      ...output.writers,
    });
    void printer.print({ type: "version", version: "1.2.3" });
    void printer.print({
      type: "log",
      record: {
        level: "info",
        kind: "message",
        category: [],
        message: "hi",
        rawMessage: "hi",
        properties: {},
        timestamp: 1,
      },
    });

    expect(output.stdout).toEqual(["●  1.2.3\n"]);
    expect(output.stderr[0]).toContain("\u001b[");
  });

  it("draws prompts and waits on stderr with its color and leaves stdout to command output", () => {
    const output = memoryWriters();
    const printer = createPrettyPrinter({
      color: { stdout: false, stderr: true },
      symbols: "unicode",
      ...output.writers,
    });
    void printer.print({
      type: "prompt",
      prompt: { kind: "confirm", message: "Deploy?", status: "active", value: false },
    });
    void printer.print({ type: "output", kind: "text", text: "data\n" });
    void printer.print({
      type: "prompt",
      prompt: { kind: "confirm", message: "Deploy?", status: "submitted", value: true },
    });
    void printer.print({
      type: "wait",
      wait: { message: "Loading", status: "active", frame: 0 },
    });
    void printer.print({
      type: "wait",
      wait: { message: "Loading", status: "closed", frame: 0 },
    });
    void printer.print({ type: "wait", wait: { message: "Static", status: "active" } });

    expect(output.stdout).toEqual(["data\n"]);
    const stderr = output.stderr.join("");
    expect(stderr).toContain("Deploy?");
    expect(stderr).toContain("Loading");
    expect(stderr).toContain("Static");
    expect(stderr).toContain("\u001b[36m");
  });

  it("closes an unsuccessful prompt before later logs", async () => {
    const output = sharedTerminal();
    const printer = createPrettyPrinter({ color: false, symbols: "unicode", ...output.writers });
    void printer.print({
      type: "prompt",
      prompt: { kind: "text", message: "Cancelled", status: "active", value: "partial" },
    });
    void printer.print({
      type: "prompt",
      prompt: { kind: "text", message: "Cancelled", status: "closed", value: "partial" },
    });
    for (const message of ["first log", "second log"]) {
      void printer.print({
        type: "log",
        record: {
          level: "info",
          kind: "message",
          category: [],
          message,
          rawMessage: message,
          properties: {},
          timestamp: 1,
        },
      });
    }

    expect(await terminalLines(output.chunks)).toEqual(["●  first log", "●  second log"]);
  });

  it("counts wrapped, multiline, ANSI, and wide-character terminal rows", () => {
    const stderr: string[] = [];
    const printer = createPrettyPrinter({
      color: true,
      symbols: "unicode",
      stdout: { write: () => undefined },
      stderr: { columns: 20, write: (value) => void stderr.push(value) },
    });
    void printer.print({
      type: "prompt",
      prompt: {
        kind: "select",
        message: "Choose a target\nSecond line",
        status: "active",
        value: "wide",
        choices: [{ value: "wide", label: "界".repeat(10), selected: true }],
      },
    });
    void printer.print({
      type: "prompt",
      prompt: {
        kind: "select",
        message: "Choose a target\nSecond line",
        status: "submitted",
        value: "wide",
        choices: [{ value: "wide", label: "界".repeat(10), selected: true }],
      },
    });

    expect(stderr[1]!.startsWith("\u001b[1A\u001b[2K".repeat(4))).toBe(true);
  });

  it("uses explicit newlines only when output columns are unknown", () => {
    const output = memoryWriters();
    const printer = createPrettyPrinter({ color: false, symbols: "unicode", ...output.writers });
    void printer.print({
      type: "prompt",
      prompt: { kind: "text", message: "Long", status: "active", value: "x".repeat(36) },
    });
    void printer.print({
      type: "prompt",
      prompt: { kind: "text", message: "Long", status: "submitted", value: "x".repeat(36) },
    });

    expect(output.stderr[0]!.endsWith("\u001b[3A\u001b[42G\u001b[?25h")).toBe(true);
    expect(output.stderr[1]!.startsWith("\u001b[?25l\u001b[1A\r\u001b[0J\u001b[?25h")).toBe(true);
  });
  it("distinguishes every level, step, and success without color", () => {
    const output = memoryWriters();
    const printer = createPrettyPrinter({
      color: false,
      symbols: "unicode",
      ...output.writers,
    });
    const records = [
      ["trace", "message"],
      ["debug", "message"],
      ["info", "message"],
      ["warning", "message"],
      ["error", "message"],
      ["fatal", "message"],
      ["info", "step"],
      ["info", "success"],
    ] as const;

    records.forEach(
      ([level, kind]) =>
        void printer.print({
          type: "log",
          record: {
            level,
            kind,
            category: [],
            message: `${level}:${kind}`,
            rawMessage: `${level}:${kind}`,
            properties: {},
            timestamp: 1,
          },
        }),
    );

    expect(output.stdout).toEqual([]);
    expect(output.stderr).toEqual([
      "·  trace:message\n",
      "◆  debug:message\n",
      "●  info:message\n",
      "▲  warning:message\n",
      "■  error:message\n",
      "✖  fatal:message\n",
      "◇  info:step\n",
      "✔  info:success\n",
    ]);
  });

  it("uses ASCII marks, category labels, bars, and multiline property values", () => {
    const output = memoryWriters();
    const printer = createPrettyPrinter({
      color: false,
      symbols: "ascii",
      ...output.writers,
    });

    void printer.print({
      type: "log",
      record: {
        level: "info",
        kind: "success",
        category: ["deploy", "upload"],
        message: "Uploaded files\nWaiting for confirmation",
        rawMessage: "Uploaded files\nWaiting for confirmation",
        properties: { "multi\nkey": "first line\nsecond line", stats: { files: 2 } },
        timestamp: 1,
      },
    });

    expect(output.stderr).toEqual([
      "+  [deploy:upload] Uploaded files\n" +
        "|  Waiting for confirmation\n" +
        "|    multi\n" +
        "|      key: first line\n" +
        "|      second line\n" +
        "|    stats: {\n" +
        "|        files: 2\n" +
        "|      }\n",
    ]);
  });

  it("renders multiline help and error details with consistent bars and stream routing", () => {
    const output = memoryWriters();
    const printer = createPrettyPrinter({
      color: false,
      symbols: "unicode",
      ...output.writers,
    });

    void printer.print({
      type: "usage",
      usage: {
        name: "tool",
        synopsis: "tool",
        arguments: [],
        options: [],
        rootOptions: [],
        commands: [],
        builtins: [],
      },
      text: "USAGE tool\n\nOPTIONS\n  --help",
      stream: "stdout",
    });
    void printer.print({
      type: "error",
      error: {
        kind: "error",
        name: "Error",
        message: "Could not deploy\nTry again",
        cause: { message: "network down" },
      },
    });

    expect(output.stdout).toEqual(["◆  USAGE tool\n│\n│  OPTIONS\n│    --help\n"]);
    expect(output.stderr).toEqual([
      "■  Could not deploy\n" +
        "│  Try again\n" +
        "│    cause: {\n" +
        "│        message: 'network down'\n" +
        "│      }\n",
    ]);
  });

  it("adds ANSI styles only when color is enabled", () => {
    const colored = memoryWriters();
    const plain = memoryWriters();
    const event: PrintEvent = { type: "version", version: "1.2.3" };

    void createPrettyPrinter({ color: true, symbols: "unicode", ...colored.writers }).print(event);
    void createPrettyPrinter({ color: false, symbols: "unicode", ...plain.writers }).print(event);

    expect(colored.stdout[0]).toContain("\u001b[");
    const ansiStyle = new RegExp(`${String.fromCodePoint(27)}\\[[0-9;]*m`, "g");
    expect(colored.stdout[0]!.replaceAll(ansiStyle, "")).toBe("●  1.2.3\n");
    expect(plain.stdout).toEqual(["●  1.2.3\n"]);
  });
});

describe("exec events", () => {
  const event: PrintEvent = {
    type: "exec",
    phase: "start",
    command: { file: "git", args: ["commit", "-m", "hello world"], cwd: "/repo" },
    stdio: { stdin: "ignore", stdout: "pipe", stderr: "pipe" },
    interactive: false,
  };

  it("renders the command and cwd on stderr", () => {
    const output = memoryWriters();
    void createPrettyPrinter({ color: false, symbols: "unicode", ...output.writers }).print(event);

    expect(output.stdout).toEqual([]);
    expect(output.stderr).toEqual(['$  git commit -m "hello world"\n│    cwd: /repo\n']);

    const colored = memoryWriters();
    void createPrettyPrinter({ color: true, symbols: "unicode", ...colored.writers }).print({
      ...event,
      command: { file: "git", args: ["status"] },
    });
    expect(colored.stderr).toEqual(["\u001b[90m$\u001b[39m  git status\n"]);
  });

  it("uses a dollar mark without a cwd line in ascii", () => {
    const output = memoryWriters();
    void createPrettyPrinter({ color: false, symbols: "ascii", ...output.writers }).print({
      ...event,
      command: { file: "git", args: ["status"] },
    });

    expect(output.stderr).toEqual(["$  git status\n"]);
  });

  it("marks a planned command with a hash and a started command with a dollar", () => {
    const output = memoryWriters();
    const skip = { ...event, phase: "skip" as const };
    void createPrettyPrinter({ color: false, symbols: "unicode", ...output.writers }).print(skip);
    expect(output.stderr).toEqual(['#  git commit -m "hello world"\n│    cwd: /repo\n']);

    const ascii = memoryWriters();
    void createPrettyPrinter({ color: false, symbols: "ascii", ...ascii.writers }).print(skip);
    expect(ascii.stderr).toEqual(['#  git commit -m "hello world"\n|    cwd: /repo\n']);
  });
});

describe("password and multiselect prompt rendering", () => {
  it("renders password prompt hidden during input and on submission", () => {
    const output = memoryWriters();
    const printer = createPrettyPrinter({ color: false, symbols: "unicode", ...output.writers });
    void printer.print({
      type: "prompt",
      prompt: { kind: "password", message: "API token", status: "active" },
    });
    expect(output.stderr[0]).toContain("?  API token");
    expect(output.stderr[0]).toContain("(input hidden)");
    expect(output.stderr[0]).toContain("input hidden · Enter submit · Esc cancel");

    void printer.print({
      type: "prompt",
      prompt: { kind: "password", message: "API token", status: "submitted" },
    });
    expect(output.stderr[1]).toContain("✔  API token: (hidden)\n");
  });

  it("renders multiselect prompt with distinct cursor, checked marks, count, warnings, and submitted labels", () => {
    const output = memoryWriters();
    const printer = createPrettyPrinter({ color: false, symbols: "unicode", ...output.writers });
    void printer.print({
      type: "prompt",
      prompt: {
        kind: "multiselect",
        message: "Packages",
        status: "active",
        values: ["core"],
        min: 1,
        max: 2,
        choices: [
          { value: "cli", label: "CLI", hint: "binary", focused: true, selected: false },
          { value: "core", label: "Core", focused: false, selected: true },
        ],
      },
    });
    expect(output.stderr[0]).toContain("?  Packages (1 selected)");
    expect(output.stderr[0]).toContain("│  > ○ CLI — binary");
    expect(output.stderr[0]).toContain("│    ● Core");
    expect(output.stderr[0]).toContain("↑/↓ move · Space toggle · Enter submit · Esc cancel");

    void printer.print({
      type: "prompt",
      prompt: {
        kind: "multiselect",
        message: "Packages",
        status: "error",
        values: [],
        min: 1,
        max: 2,
        error: "Select at least 1 option",
        choices: [
          { value: "cli", label: "CLI", focused: true, selected: false },
          { value: "core", label: "Core", focused: false, selected: false },
        ],
      },
    });
    expect(output.stderr[1]).toContain("?  Packages (0 selected)");
    expect(output.stderr[1]).toContain(
      "│  ↑/↓ move · Space toggle · Enter submit · Esc cancel\n│  ▲ Select at least 1 option\n",
    );

    void printer.print({
      type: "prompt",
      prompt: {
        kind: "multiselect",
        message: "Packages",
        status: "submitted",
        values: ["cli", "core"],
        min: 1,
        max: 2,
        choices: [
          { value: "cli", label: "CLI", focused: true, selected: true },
          { value: "core", label: "Core", focused: false, selected: true },
        ],
      },
    });
    expect(output.stderr[2]).toContain("✔  Packages: CLI, Core\n");

    const emptyOutput = memoryWriters();
    const emptyPrinter = createPrettyPrinter({
      color: false,
      symbols: "ascii",
      ...emptyOutput.writers,
    });
    void emptyPrinter.print({
      type: "prompt",
      prompt: {
        kind: "multiselect",
        message: "Optional",
        status: "submitted",
        values: [],
        min: 0,
        max: 1,
        choices: [{ value: "a", label: "A", focused: true, selected: false }],
      },
    });
    expect(emptyOutput.stderr[0]).toBe("+  Optional: (none)\n");
  });
});

it.each([true, false])("shares scoped plain lines with the timeline (color %s)", async (color) => {
  const { LogHistory } = await import("@hacksh/ui");
  const { projectRunEvent } = await import("./run-actions.ts");
  const history = new LogHistory();
  const { writers, stderr } = memoryWriters();
  const plain = createPrettyPrinter({ ...writers, color });
  const api = { name: "API", id: "a" },
    build = { name: "Build", id: "b" };
  const base = {
    timestamp: 0,
    category: ["demo"],
    properties: {},
    level: "info",
    kind: "step",
    rawMessage: "",
    message: "Build",
    scope: [api],
  } as const;
  for (const record of [
    { ...base, message: "API", scope: [], branch: { type: "group", id: "a" } },
    { ...base, branch: { type: "step-start", id: "b" } },
    { ...base, scope: [api, build], level: "debug", kind: "message", message: "details" },
    { ...base, scope: [api, build], level: "warning", kind: "message", message: "check\nagain" },
    { ...base, branch: { type: "step-end", id: "b", durationMs: 1500, success: false } },
  ] as const) {
    const event = { type: "log", record } as const;
    await plain.print(event);
    projectRunEvent(event, { color, hideVerbose: true }, history);
  }
  expect(stderr.join("")).toBe(history.allLines.join("\n") + "\n");
  expect(history.lines).toHaveLength(4);
  if (!color)
    expect(history.lines).toEqual([
      "[API] → Build",
      "[API › Build] ▲ check",
      "[API › Build] again",
      "[API] ✘ Build (1.5s)",
    ]);
});
