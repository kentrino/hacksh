import { inspect, stripVTControlCharacters, styleText } from "node:util";
import type { HackshErrorSummary } from "./errors.ts";
import { formatExecCommand } from "./exec.ts";
import type { LogLevel, LogRecord } from "./logger.ts";
import {
  eventStream,
  resolveTerminalMode,
  type AutocompletePromptState,
  type ConfirmPromptState,
  type OutputPrintEvent,
  type ExecOutputPrintEvent,
  type OutputWriter,
  type Printer,
  type PrintEvent,
  type PromptState,
  type SelectPromptState,
  type StreamColors,
  type TerminalOutput,
  type TextPromptState,
  type WaitPromptState,
} from "./printer.ts";
import { normalizeJson } from "./serialization.ts";

type DecoratedEvent = Exclude<PrintEvent, OutputPrintEvent>;
/** Events drawn with a mark and the generic line layout; child output has its own renderer. */
type MarkedEvent = Exclude<DecoratedEvent, ExecOutputPrintEvent>;

type PrettyMark =
  | LogLevel
  | "step"
  | "success"
  | "usage"
  | "version"
  | "errorEvent"
  | "prompt"
  | "wait"
  | "exec"
  | "execSkip";
type TextStyle = Parameters<typeof styleText>[0];

interface PrettySymbols {
  bar: string;
  selected: string;
  unselected: string;
  spinner: readonly string[];
  marks: Record<PrettyMark, string>;
}

const unicodeSymbols: PrettySymbols = {
  bar: "│",
  selected: "●",
  unselected: "○",
  spinner: ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"],
  marks: {
    trace: "·",
    debug: "◆",
    info: "●",
    warning: "▲",
    error: "■",
    fatal: "✖",
    step: "◇",
    success: "✔",
    usage: "◆",
    version: "●",
    errorEvent: "■",
    prompt: "?",
    wait: "│",
    exec: "$",
    execSkip: "#",
  },
};

const asciiSymbols: PrettySymbols = {
  bar: "|",
  selected: "*",
  unselected: "o",
  spinner: ["|", "/", "-", "\\"],
  marks: {
    trace: ".",
    debug: ":",
    info: "i",
    warning: "!",
    error: "x",
    fatal: "X",
    step: ">",
    success: "+",
    usage: "?",
    version: "i",
    errorEvent: "x",
    prompt: "?",
    wait: "|",
    exec: "$",
    execSkip: "#",
  },
};

const markStyles: Record<PrettyMark, TextStyle> = {
  trace: "gray",
  debug: "magenta",
  info: "blue",
  warning: "yellow",
  error: "red",
  fatal: ["bgRed", "white", "bold"],
  step: "cyan",
  success: "green",
  usage: "cyan",
  version: "blue",
  errorEvent: "red",
  prompt: "cyan",
  wait: "gray",
  exec: "gray",
  execSkip: "gray",
};

/** Symbol set for marks, the rail, choices, and the spinner. */
export type SymbolSet = "unicode" | "ascii";

export interface PrettyPrinterOptions {
  /**
   * One flag for both streams, or a flag per stream.
   * Omit it to decide per stream from `CI`, `NO_COLOR`, and whether the stream is a TTY.
   */
  color?: boolean | StreamColors;
  /** Symbols for marks, the rail, choices, and the spinner. Defaults to "unicode". */
  symbols?: SymbolSet;
  stdout?: TerminalOutput;
  stderr?: OutputWriter;
}

function safelyInspect(value: unknown): string {
  if (typeof value === "string") return value;
  try {
    return inspect(value, {
      breakLength: 80,
      colors: false,
      compact: false,
      depth: null,
      sorted: true,
    });
  } catch {
    return "[Unserializable]";
  }
}

function propertyLines(properties: Readonly<Record<string, unknown>>): string[] {
  const lines: string[] = [];
  for (const key of Object.keys(properties).sort()) {
    const rendered = `  ${key}: ${safelyInspect(properties[key])}`.split("\n");
    lines.push(rendered[0] ?? "");
    for (const continuation of rendered.slice(1)) lines.push(`    ${continuation}`);
  }
  return lines;
}

function logLines(record: LogRecord): string[] {
  const category = record.category.length > 0 ? `[${record.category.join(":")}] ` : "";
  const message = record.message.split("\n");
  return [
    `${category}${message[0] ?? ""}`,
    ...message.slice(1),
    ...propertyLines(record.properties),
  ];
}

function errorLines(error: HackshErrorSummary): string[] {
  const lines = error.message.split("\n");
  const details: Record<string, unknown> = {};
  if (error.properties !== undefined) Object.assign(details, error.properties);
  if ("reason" in error && error.reason !== undefined) details.reason = error.reason;
  if (error.kind === "config") details.file = error.file;
  if ((error.kind === "usage" || error.kind === "validation") && error.route !== undefined) {
    details.route = error.route;
  }
  if (error.kind === "prompt") details.prompt = error.prompt;
  if ((error.kind === "config" || error.kind === "stdin") && error.line !== undefined) {
    details.line = error.line;
  }
  if (error.kind === "config" && error.column !== undefined) details.column = error.column;
  if (error.kind === "exit") details.exitCode = error.exitCode;
  if (error.cause !== undefined) details.cause = error.cause;
  if (error.kind === "thrown" && error.value !== undefined) details.value = error.value;
  lines.push(...propertyLines(details));
  if (error.kind === "stdin") {
    for (const { path, message } of error.issues ?? []) {
      const label = path?.join(".") || "stdin";
      const [first, ...rest] = stripVTControlCharacters(`${label}: ${message}`).split("\n");
      lines.push(`  ${first}`, ...rest.map((line) => `    ${line}`));
    }
  }
  return lines;
}

function outputText(event: OutputPrintEvent): string {
  if (event.kind === "text") return event.text;
  return `${JSON.stringify(normalizeJson(event.data), null, 2)}\n`;
}

function eventMark(event: MarkedEvent): PrettyMark {
  if (event.type === "usage") return "usage";
  if (event.type === "version") return "version";
  if (event.type === "error") return "errorEvent";
  if (event.type === "prompt") {
    if (event.prompt.kind === "wait") return "wait";
    return event.prompt.status === "submitted" ? "success" : "prompt";
  }
  if (event.type === "exec") return event.phase === "skip" ? "execSkip" : "exec";
  return event.record.kind === "message" ? event.record.level : event.record.kind;
}

function eventLines(event: MarkedEvent): string[] {
  switch (event.type) {
    case "usage":
      return event.text.split("\n");
    case "version":
      return event.version.split("\n");
    case "error":
      return errorLines(event.error);
    case "log":
      return logLines(event.record);
    case "prompt": {
      const { prompt } = event;
      if (prompt.kind === "wait") return prompt.message.split("\n");
      if (prompt.status === "submitted") {
        const result =
          prompt.kind === "select" || prompt.kind === "autocomplete"
            ? (prompt.choices.find(({ value }) => value === prompt.value)?.label ?? prompt.value)
            : prompt.kind === "confirm"
              ? prompt.value
                ? "Yes"
                : "No"
              : prompt.value;
        return [`${prompt.message}: ${result}`];
      }
      const lines = [prompt.message];
      if (prompt.kind === "select") {
        for (const choice of prompt.choices) {
          lines.push(
            `${choice.selected ? ">" : " "} ${choice.label}${choice.hint ? ` — ${choice.hint}` : ""}`,
          );
        }
      } else if (prompt.kind === "confirm") {
        lines.push(
          `${prompt.value ? "Yes" : "No"}${prompt.defaultValue === undefined ? "" : ` (default: ${prompt.defaultValue ? "yes" : "no"})`}`,
        );
      } else {
        lines.push(prompt.value || (prompt.placeholder ? `(${prompt.placeholder})` : ""));
      }
      if (prompt.error) lines.push(prompt.error);
      return lines;
    }
    case "exec": {
      const lines = [formatExecCommand(event.command)];
      if (event.command.cwd !== undefined) lines.push(...propertyLines({ cwd: event.command.cwd }));
      return lines;
    }
  }
}

function colorize(enabled: boolean, style: TextStyle, text: string): string {
  return enabled ? styleText(style, text, { validateStream: false }) : text;
}

const graphemeSegmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
const invisibleGrapheme = /^[\p{Mark}\p{Cf}]+$/u;
const combiningMark = /[\p{Mark}\p{Cf}]/u;
const emoji = /\p{Extended_Pictographic}|\p{Regional_Indicator}|\u20e3/u;

function isWideCodePoint(codePoint: number): boolean {
  return (
    codePoint >= 0x1100 &&
    (codePoint <= 0x115f ||
      codePoint === 0x2329 ||
      codePoint === 0x232a ||
      (codePoint >= 0x2e80 && codePoint <= 0xa4cf && codePoint !== 0x303f) ||
      (codePoint >= 0xac00 && codePoint <= 0xd7a3) ||
      (codePoint >= 0xf900 && codePoint <= 0xfaff) ||
      (codePoint >= 0xfe10 && codePoint <= 0xfe19) ||
      (codePoint >= 0xfe30 && codePoint <= 0xfe6f) ||
      (codePoint >= 0xff00 && codePoint <= 0xff60) ||
      (codePoint >= 0xffe0 && codePoint <= 0xffe6) ||
      (codePoint >= 0x20000 && codePoint <= 0x3fffd))
  );
}

interface TerminalPosition {
  row: number;
  column: number;
}

function terminalPosition(text: string, columns: number | undefined): TerminalPosition {
  const width =
    Number.isInteger(columns) && columns !== undefined && columns > 0 ? columns : undefined;
  let row = 0;
  let column = 0;
  for (const { segment } of graphemeSegmenter.segment(stripVTControlCharacters(text))) {
    if (segment === "\n" || segment === "\r\n") {
      row += 1;
      column = 0;
      continue;
    }
    if (segment === "\r") {
      column = 0;
      continue;
    }
    if (invisibleGrapheme.test(segment)) continue;
    let cells = 0;
    if (segment === "\t") {
      cells = 8 - (column % 8);
    } else if (emoji.test(segment) || isWideCodePoint(segment.codePointAt(0)!)) {
      cells = 2;
    } else {
      for (const value of segment) {
        const point = value.codePointAt(0)!;
        if (point < 0x20 || (point >= 0x7f && point < 0xa0)) continue;
        if (!combiningMark.test(value)) cells += 1;
      }
    }
    if (cells === 0) continue;
    if (width && column + cells > width) {
      row += 1;
      column = 0;
    }
    column += width ? Math.min(cells, width) : cells;
  }
  return { row, column };
}

function renderedRows(rendered: string, columns: number | undefined): number {
  return terminalPosition(rendered, columns).row + 1;
}

interface ActivePrompt {
  kind: PromptState["kind"];
  rendered: string;
  lines: number;
  cursor?: TerminalPosition & { visible: boolean };
}

function consoleWriter(method: "log" | "error", stream: TerminalOutput): TerminalOutput {
  return {
    get isTTY() {
      return stream.isTTY;
    },
    get columns() {
      return stream.columns;
    },
    write(text) {
      if (!text.endsWith("\n")) return stream.write(text);
      console[method](text.slice(0, -1));
    },
  };
}

function isTTYWriter(writer: OutputWriter): boolean {
  return (writer as { readonly isTTY?: unknown }).isTTY === true;
}

/** Create the fixed human-readable renderer used for pretty output. */
export function createPrettyPrinter(options: PrettyPrinterOptions = {}): Printer {
  const useConsole = options.stdout === undefined && options.stderr === undefined;
  const stdout =
    options.stdout ?? (useConsole ? consoleWriter("log", process.stdout) : process.stdout);
  const stderr =
    options.stderr ?? (useConsole ? consoleWriter("error", process.stderr) : process.stderr);
  const symbols = options.symbols === "ascii" ? asciiSymbols : unicodeSymbols;
  const colors =
    options.color === undefined
      ? resolveTerminalMode({
          stdoutIsTTY: isTTYWriter(stdout),
          stderrIsTTY: isTTYWriter(stderr),
        }).color
      : typeof options.color === "boolean"
        ? { stdout: options.color, stderr: options.color }
        : options.color;
  let activePrompt: ActivePrompt | undefined;

  function promptHeaderLines(
    message: string,
    bar: string,
    accent: (text: string) => string,
  ): string[] {
    const messageLines = message.split("\n");
    return [
      `${accent(symbols.marks.prompt)}  ${messageLines[0] ?? ""}`,
      ...messageLines.slice(1).map((line) => `${bar}${line ? `  ${line}` : ""}`),
    ];
  }

  function renderConfirm(prompt: ConfirmPromptState, color: boolean): string {
    const bar = colorize(color, "gray", symbols.bar);
    const accent = (text: string): string => colorize(color, "cyan", text);
    const muted = (text: string): string => colorize(color, "gray", text);
    const option = (word: string, selected: boolean): string => {
      const head = word[0]!;
      const rest = word.slice(1);
      if (selected) {
        return `${accent(symbols.selected)} ${colorize(color, ["cyan", "underline"], head)}${accent(rest)}`;
      }
      return `${muted(symbols.unselected)} ${colorize(color, ["gray", "underline"], head)}${muted(rest)}`;
    };
    const lines = [
      ...promptHeaderLines(prompt.message, bar, accent),
      `${bar}  ${option("Yes", prompt.value)}   ${option("No", !prompt.value)}`,
      bar,
      `${bar}  ${muted("←/→ switch · y/n choose · Enter confirm · Esc cancel")}`,
    ];
    if (prompt.error) {
      lines.push(
        `${bar}  ${colorize(color, "yellow", `${symbols.marks.warning} ${prompt.error}`)}`,
      );
    }
    return lines.join("\n");
  }

  function renderSelect(prompt: SelectPromptState, color: boolean): string {
    const bar = colorize(color, "gray", symbols.bar);
    const accent = (text: string): string => colorize(color, "cyan", text);
    const muted = (text: string): string => colorize(color, "gray", text);
    const lines = promptHeaderLines(prompt.message, bar, accent);
    for (const choice of prompt.choices) {
      lines.push(
        `${bar}  ${choice.selected ? accent(">") : " "} ${choice.selected ? accent(choice.label) : choice.label}${choice.hint ? ` ${muted(`— ${choice.hint}`)}` : ""}`,
      );
    }
    lines.push(bar);
    lines.push(`${bar}  ${muted("↑/↓ move · Enter select · Esc cancel")}`);
    if (prompt.error) {
      lines.push(
        `${bar}  ${colorize(color, "yellow", `${symbols.marks.warning} ${prompt.error}`)}`,
      );
    }
    return lines.join("\n");
  }

  function renderText(prompt: TextPromptState, color: boolean): string {
    const bar = colorize(color, "gray", symbols.bar);
    const accent = (text: string): string => colorize(color, "cyan", text);
    const muted = (text: string): string => colorize(color, "gray", text);
    const lines = [
      ...promptHeaderLines(prompt.message, bar, accent),
      `${bar}  ${accent(">")} ${prompt.value || muted(prompt.placeholder ?? "")} `,
    ];
    if (prompt.error) {
      lines.push(
        `${bar}  ${colorize(color, "yellow", `${symbols.marks.warning} ${prompt.error}`)}`,
      );
    }
    lines.push(bar);
    lines.push(`${bar}  ${muted("type to edit · Enter submit · Esc cancel")}`);
    return lines.join("\n");
  }

  function renderAutocomplete(prompt: AutocompletePromptState, color: boolean): string {
    const bar = colorize(color, "gray", symbols.bar);
    const accent = (text: string): string => colorize(color, "cyan", text);
    const muted = (text: string): string => colorize(color, "gray", text);
    const input = prompt.phase === "input";
    const lines = [
      `${accent(symbols.marks.prompt)}  ${prompt.message}`,
      `${bar}  ${input ? accent(">") : " "} ${prompt.query || muted(prompt.placeholder ?? "")} `,
      bar,
    ];
    for (const choice of prompt.choices) {
      lines.push(
        `${bar}  ${choice.selected ? accent(">") : " "} ${choice.selected ? accent(choice.label) : choice.label}${choice.hint ? ` ${muted(`— ${choice.hint}`)}` : ""}`,
      );
    }
    if (prompt.choices.length === 0) {
      lines.push(`${bar}    ${muted("No matches. Keep typing or backspace.")}`);
    }
    lines.push(bar);
    lines.push(
      `${bar}  ${muted(input ? "INPUT · type to filter · ↓ select · Esc cancel" : "SELECT · ↑/↓ move · Enter choose · Esc edit")}`,
    );
    if (prompt.error) lines.push(`${bar}  ${prompt.error}`);
    return lines.join("\n");
  }

  function render(event: DecoratedEvent): string {
    const color = colors[eventStream(event)];
    if (event.type === "prompt" && event.prompt.status !== "submitted") {
      if (event.prompt.kind === "autocomplete") return renderAutocomplete(event.prompt, color);
      if (event.prompt.kind === "confirm") return renderConfirm(event.prompt, color);
      if (event.prompt.kind === "select") return renderSelect(event.prompt, color);
      if (event.prompt.kind === "text") return renderText(event.prompt, color);
    }
    if (event.type === "exec-output") {
      const bar = colorize(color, "gray", symbols.bar);
      return `${bar}${event.text ? `  ${colorize(color, "gray", event.text)}` : ""}`;
    }
    const mark = eventMark(event);
    const lines = eventLines(event);
    const firstPrefix =
      event.type === "prompt" && event.prompt.kind === "wait" && event.prompt.frame !== undefined
        ? colorize(color, "cyan", symbols.spinner[event.prompt.frame % symbols.spinner.length]!)
        : colorize(color, markStyles[mark], symbols.marks[mark]);
    const barPrefix = colorize(color, "gray", symbols.bar);
    return lines
      .map((line, index) => `${index === 0 ? firstPrefix : barPrefix}${line ? `  ${line}` : ""}`)
      .join("\n");
  }

  function settledWait(prompt: WaitPromptState): string {
    const mark = prompt.failed ? "fatal" : "success";
    const style = prompt.failed ? "red" : markStyles.success;
    const bar = colorize(colors.stdout, "gray", symbols.bar);
    const text = prompt.message.split("\n").join(`\n${bar}  `);
    return `${colorize(colors.stdout, style, symbols.marks[mark])}  ${text}\n`;
  }

  function eraseActivePrompt(): string {
    if (!activePrompt) return "";
    if (activePrompt.cursor) {
      const up = activePrompt.cursor.row > 0 ? `\u001b[${activePrompt.cursor.row}A` : "";
      return `\u001b[?25l${up}\r\u001b[0J`;
    }
    const reset = activePrompt.kind === "wait" ? "\r\u001b[2K" : "";
    return `${reset}${"\u001b[1A\u001b[2K".repeat(activePrompt.lines)}`;
  }

  function drawActivePrompt(): string {
    if (!activePrompt) return "";
    const { rendered, lines, cursor } = activePrompt;
    if (!cursor) return `${rendered}\n`;
    const up = lines - cursor.row;
    return `${rendered}\n${up > 0 ? `\u001b[${up}A` : ""}\u001b[${cursor.column + 1}G\u001b[?25${cursor.visible ? "h" : "l"}`;
  }

  function finishActivePrompt(railOnFinish = true): string {
    const restore = activePrompt?.cursor ? "\u001b[?25h" : "";
    const rail =
      activePrompt?.kind === "wait" && railOnFinish
        ? `${colorize(colors.stdout, "gray", symbols.bar)}\n`
        : "";
    activePrompt = undefined;
    return `${restore}${rail}`;
  }

  return {
    print(event) {
      if (event.type === "output") {
        const erase = eraseActivePrompt();
        const text = outputText(event);
        stdout.write(`${erase}${text}`);
        if (activePrompt) {
          // Keep a partial output line outside the frame that the next redraw erases.
          const separator =
            (activePrompt.cursor || activePrompt.kind === "wait") && text && !text.endsWith("\n")
              ? "\n"
              : "";
          stdout.write(`${separator}${drawActivePrompt()}`);
        }
        return;
      }
      if (
        event.type === "prompt" &&
        event.prompt.kind === "wait" &&
        event.prompt.frame === undefined
      ) {
        if (event.prompt.status !== "closed") stdout.write(`${render(event)}\n`);
        return;
      }
      const rendered = render(event);
      if (event.type === "prompt") {
        const erase = eraseActivePrompt();
        if (event.prompt.status === "closed") {
          const wasWait = activePrompt?.kind === "wait";
          const restore = finishActivePrompt(false);
          const settled =
            wasWait && erase && event.prompt.kind === "wait" && event.prompt.end !== "vanish"
              ? settledWait(event.prompt)
              : "";
          if (erase || restore || settled) stdout.write(`${erase}${restore}${settled}`);
          return;
        }
        if (event.prompt.status === "submitted") {
          const restore = finishActivePrompt();
          stdout.write(`${erase}${restore}${rendered}\n`);
          return;
        }
        const hasCursor = event.prompt.kind === "autocomplete" || event.prompt.kind === "text";
        const restore = activePrompt?.cursor && !hasCursor ? "\u001b[?25h" : "";
        activePrompt = {
          kind: event.prompt.kind,
          rendered,
          lines: renderedRows(rendered, stdout.columns),
        };
        if (event.prompt.kind === "autocomplete" || event.prompt.kind === "text") {
          const { prompt } = event;
          const inputText = prompt.kind === "autocomplete" ? prompt.query : prompt.value;
          const header =
            prompt.kind === "autocomplete"
              ? `${symbols.marks.prompt}  ${prompt.message}`
              : promptHeaderLines(prompt.message, symbols.bar, (text) => text).join("\n");
          const cursor = terminalPosition(
            `${header}\n${symbols.bar}  > ${inputText}`,
            stdout.columns,
          );
          // The input's trailing space resolves pending wrap at an exact right edge.
          if (cursor.column === stdout.columns) {
            cursor.row += 1;
            cursor.column = 0;
          }
          activePrompt.cursor = {
            ...cursor,
            visible: prompt.kind === "text" || prompt.phase === "input",
          };
        }
        stdout.write(`${erase}${restore}${drawActivePrompt()}`);
        return;
      }

      const erase = eraseActivePrompt();
      if (!activePrompt) {
        (eventStream(event) === "stdout" ? stdout : stderr).write(`${rendered}\n`);
        return;
      }

      const restore = event.type === "error" ? finishActivePrompt() : "";
      stdout.write(`${erase}${restore}`);
      (eventStream(event) === "stdout" ? stdout : stderr).write(`${rendered}\n`);
      if (activePrompt) stdout.write(drawActivePrompt());
    },
  };
}
