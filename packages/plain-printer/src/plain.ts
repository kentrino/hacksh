import { isTerminalExecEvent } from "./exec-group.ts";
import { renderLine, type Line, type Tone } from "../dist/line.js";
import { inspect, stripVTControlCharacters, styleText } from "node:util";
import {
  eventStream,
  resolveTerminalMode,
  type AutocompletePromptState,
  type ConfirmPromptState,
  type ExecOutputPrintEvent,
  type HackshErrorSummary,
  type LogLevel,
  type LogRecord,
  type MultiselectPromptState,
  type Notice,
  type OutputPrintEvent,
  type OutputWriter,
  type PasswordPromptState,
  type Printer,
  type PrintEvent,
  type RawPrintEvent,
  type PromptPrintEvent,
  type PromptState,
  type SelectPromptState,
  type StdinIssueSummary,
  type StreamColors,
  type TerminalOutput,
  type TextPromptState,
  type UsagePrintEvent,
  type WaitPrintEvent,
  type WaitState,
} from "./printer.ts";
import { formatExecCommand, normalizeJson } from "./serialization.ts";

type DecoratedEvent = Exclude<PrintEvent, OutputPrintEvent | RawPrintEvent>;
/** Events drawn with a mark and the generic line layout; child output has its own renderer. */
type MarkedEvent = Exclude<DecoratedEvent, ExecOutputPrintEvent>;

type PlainMark =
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

interface PlainSymbols {
  bar: string;
  selected: string;
  unselected: string;
  spinner: readonly string[];
  marks: Record<PlainMark, string>;
}

const unicodeSymbols: PlainSymbols = {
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

const asciiSymbols: PlainSymbols = {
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

const markStyles: Record<PlainMark, Tone> = {
  trace: "gray",
  debug: "magenta",
  info: "blue",
  warning: "yellow",
  error: "red",
  fatal: "fatal",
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

export interface PlainPrinterOptions {
  /**
   * One flag for both streams, or a flag per stream.
   * Omit it to decide per stream from `CI`, `NO_COLOR`, and whether the stream is a TTY.
   */
  color?: boolean | StreamColors;
  /** Symbols for marks, the rail, choices, and the spinner. Defaults to "unicode". */
  symbols?: SymbolSet;
  stdout?: TerminalOutput;
  /** Receives prompts, waits, logs, errors, and exec events. */
  stderr?: TerminalOutput;
}

export interface PlainPrinterInternalOptions extends PlainPrinterOptions {
  readonly frameContext?: () => readonly string[];
  readonly renderActivePrompt?: ((prompt: PromptState) => string) | undefined;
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

export function errorNotice(error: HackshErrorSummary): Notice {
  const lines: string[] = [];
  const details: Record<string, unknown> = {};
  if (error.properties !== undefined) Object.assign(details, error.properties);
  let issues: readonly StdinIssueSummary[] | undefined;
  let issueFallback = "stdin";
  switch (error.kind) {
    case "error":
    case "unexpected":
      break;
    case "usage":
      if (error.reason !== undefined) details.reason = error.reason;
      if (error.route !== undefined) details.route = error.route;
      break;
    case "validation":
      details.reason = error.reason;
      if (error.route !== undefined) details.route = error.route;
      break;
    case "config":
      details.reason = error.reason;
      details.file = error.file;
      if (error.line !== undefined) details.line = error.line;
      if (error.column !== undefined) details.column = error.column;
      break;
    case "exec":
      details.reason = error.reason;
      break;
    case "exit":
      details.exitCode = error.exitCode;
      break;
    case "pipe":
      details.reason = error.reason;
      issues = error.issues;
      issueFallback = "pipe";
      break;
    case "prompt":
      details.reason = error.reason;
      details.prompt = error.prompt;
      break;
    case "stdin":
      details.reason = error.reason;
      if (error.line !== undefined) details.line = error.line;
      issues = error.issues;
      issueFallback = "stdin";
      break;
    case "thrown":
      if (error.value !== undefined) details.value = error.value;
      break;
    default: {
      const _exhaustive: never = error;
      return _exhaustive;
    }
  }
  if (error.cause !== undefined) details.cause = error.cause;

  if (issues !== undefined) {
    for (const { path, message } of issues) {
      const label = path?.join(".") || issueFallback;
      const [first, ...rest] = stripVTControlCharacters(`${label}: ${message}`).split("\n");
      lines.push(`  ${first}`, ...rest.map((line) => `    ${line}`));
    }
  }
  return { title: error.message, tone: "error" as const, details, lines };
}

function outputText(event: OutputPrintEvent): string {
  if (event.kind === "text") return event.text;
  return `${JSON.stringify(normalizeJson(event.data), null, 2)}\n`;
}

function eventMark(event: MarkedEvent): PlainMark {
  if (event.type === "notice") return event.notice.tone ?? "info";
  if (event.type === "usage") return "usage";
  if (event.type === "version") return "version";
  if (event.type === "error") return "errorEvent";
  if (event.type === "prompt") return event.prompt.status === "submitted" ? "success" : "prompt";
  if (event.type === "wait") return "wait";
  if (event.type === "exec") return event.phase === "skip" ? "execSkip" : "exec";
  return event.record.kind === "message" ? event.record.level : event.record.kind;
}

function eventLines(event: MarkedEvent): string[] {
  switch (event.type) {
    case "usage":
      return event.text.split("\n");
    case "version":
      return event.version.split("\n");
    case "notice":
      return [
        ...event.notice.title.split("\n"),
        ...propertyLines(event.notice.details ?? {}),
        ...(event.notice.lines ?? []).map((line) => stripVTControlCharacters(line)),
      ];
    case "error":
      return eventLines({ type: "notice", notice: errorNotice(event.error) });
    case "task":
    case "log":
      return logLines(event.record);
    case "wait":
      return event.wait.message.split("\n");
    case "prompt": {
      const { prompt } = event;
      if (prompt.status === "submitted") {
        if (prompt.kind === "password") return [`${prompt.message}: (hidden)`];
        const result =
          prompt.kind === "select" || prompt.kind === "autocomplete"
            ? (prompt.choices.find(({ value }) => value === prompt.value)?.label ?? prompt.value)
            : prompt.kind === "multiselect"
              ? prompt.values.length === 0
                ? "(none)"
                : prompt.values
                    .map((value) => prompt.choices.find((c) => c.value === value)?.label ?? value)
                    .join(", ")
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
      } else if (prompt.kind === "multiselect") {
        for (const choice of prompt.choices) {
          lines.push(
            `${choice.focused ? ">" : " "} ${choice.selected ? "[x]" : "[ ]"} ${choice.label}${choice.hint ? ` — ${choice.hint}` : ""}`,
          );
        }
      } else if (prompt.kind === "confirm") {
        lines.push(
          `${prompt.value ? "Yes" : "No"}${prompt.defaultValue === undefined ? "" : ` (default: ${prompt.defaultValue ? "yes" : "no"})`}`,
        );
      } else if (prompt.kind === "password") {
        lines.push("(input hidden)");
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

function describeLines(
  event: DecoratedEvent,
  symbols: PlainSymbols,
  activePrompt: boolean,
): { rows: Line[]; rawLines: string[] } {
  if (event.type === "exec-output") {
    return {
      rows: [
        {
          mark: symbols.bar,
          tone: "gray",
          gap: event.text ? "  " : "",
          body: event.text,
          bodyTone: event.text ? "gray" : undefined,
        },
      ],
      rawLines: [event.text],
    };
  }
  const mark = eventMark(event);
  if (event.type === "log" || event.type === "task") {
    const { scope, branch, message } = event.record;
    const path = scope?.map((part) => part.name.replace(/[\r\n]/gu, " ")).join(" › ");
    const prefix = path ? "[" + path + "] " : undefined;
    if (branch) {
      if (branch.type === "group") return { rows: [], rawLines: [] };
      const ascii = symbols === asciiSymbols;
      const end = branch.type === "step-end" ? branch : undefined;
      const icon = end?.skipped
        ? "#"
        : !end
          ? ascii
            ? ">"
            : "→"
          : end.success
            ? symbols.marks.success
            : ascii
              ? "x"
              : "✘";
      const duration = end?.skipped
        ? " (skipped)"
        : end
          ? " (" + (end.durationMs / 1000).toFixed(1) + "s)"
          : "";
      return {
        rows: [
          {
            path: prefix,
            mark: icon,
            tone: !end || end.skipped ? "cyan" : end.success ? "green" : "red",
            gap: " ",
            body: message.replace(/[\r\n]/gu, " ") + duration,
          },
        ],
        rawLines: [message],
      };
    }
    if (scope?.length) {
      const rawLines = logLines({ ...event.record, category: [] });
      return {
        rawLines,
        rows: rawLines.map((body, i) => {
          const badge = i === 0 && mark !== "info";
          return {
            path: prefix,
            mark: badge ? symbols.marks[mark] : undefined,
            tone: markStyles[mark],
            gap: badge ? " " : "",
            body,
          };
        }),
      };
    }
  }
  const rawLines = eventLines(event);
  const completed = activePrompt && event.type === "prompt" && event.prompt.status === "submitted";
  const spinner =
    event.type === "wait" && event.wait.frame !== undefined
      ? symbols.spinner[event.wait.frame % symbols.spinner.length]
      : undefined;
  return {
    rawLines,
    rows: rawLines.map((body, i) => ({
      mark: i === 0 ? (spinner ?? symbols.marks[mark]) : symbols.bar,
      tone: i === 0 ? (spinner ? "cyan" : markStyles[mark]) : "gray",
      gap: body ? "  " : "",
      body,
      bodyTone: completed && body ? "white" : undefined,
    })),
  };
}

/** Render an entire help block before the UI takes ownership of the terminal. */
export function renderPlainHelp(event: UsagePrintEvent, color: boolean, symbols?: SymbolSet) {
  return (
    describeLines(event, symbols === "ascii" ? asciiSymbols : unicodeSymbols, false)
      .rows.map((row) => renderLine(row, color))
      .join("\n") + "\n"
  );
}

export function formatRunEvent(
  event: Exclude<PrintEvent, PromptPrintEvent | WaitPrintEvent>,
  color: boolean,
) {
  if (event.type === "raw") return { rows: [], lines: [], rawLines: [], text: event.text };
  if (event.type === "output")
    return { rows: [], lines: [], rawLines: [], text: outputText(event) };
  const formatted = describeLines(event, unicodeSymbols, false);
  const lines = formatted.rows.map((row) => renderLine(row, color));
  return { ...formatted, lines, text: lines.join("\n") + "\n" };
}

export function settledWaitRows(wait: WaitState, symbols = unicodeSymbols): Line[] {
  return wait.message.split("\n").map((body, i) => ({
    mark: i ? symbols.bar : symbols.marks[wait.failed ? "fatal" : "success"],
    tone: i ? "gray" : wait.failed ? "red" : "green",
    gap: "  ",
    body,
  }));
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
  kind: PromptState["kind"] | "wait";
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
export function createPlainPrinter(options: PlainPrinterInternalOptions = {}): Printer {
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
    const hasDetails = prompt.choices.some((choice) => choice.details && choice.details.length > 0);
    const lines = promptHeaderLines(prompt.message, bar, accent);
    for (const choice of prompt.choices) {
      lines.push(
        `${bar}  ${choice.selected ? accent(">") : " "} ${choice.selected ? accent(choice.label) : choice.label}${choice.hint ? ` ${muted(`— ${choice.hint}`)}` : ""}`,
      );
      if (choice.selected && prompt.detailsOpen && choice.details && choice.details.length > 0) {
        const blockWidth = Math.max(
          ...choice.details.map((line) => terminalPosition(line, undefined).column),
        );
        for (const detailLine of choice.details) {
          const width = terminalPosition(detailLine, undefined).column;
          const padded = ` ${detailLine}${" ".repeat(Math.max(0, blockWidth - width))} `;
          const styled = color ? colorize(true, "bgGray", padded) : padded;
          lines.push(`${bar}    ${styled}`);
        }
      }
    }
    lines.push(bar);
    const footer = hasDetails
      ? prompt.detailsOpen
        ? "↑/↓ move · Space hide help · Enter select · Esc cancel"
        : "↑/↓ move · Space help · Enter select · Esc cancel"
      : "↑/↓ move · Enter select · Esc cancel";
    lines.push(`${bar}  ${muted(footer)}`);
    if (prompt.error) {
      lines.push(
        `${bar}  ${colorize(color, "yellow", `${symbols.marks.warning} ${prompt.error}`)}`,
      );
    }
    return lines.join("\n");
  }

  function renderMultiselect(prompt: MultiselectPromptState, color: boolean): string {
    const bar = colorize(color, "gray", symbols.bar);
    const accent = (text: string): string => colorize(color, "cyan", text);
    const muted = (text: string): string => colorize(color, "gray", text);
    const header = promptHeaderLines(prompt.message, bar, accent);
    header[0] = `${header[0]} ${muted(`(${prompt.values.length} selected)`)}`;
    const lines = [...header];
    for (const choice of prompt.choices) {
      const cursor = choice.focused ? accent(">") : " ";
      const check = choice.selected ? accent(symbols.selected) : muted(symbols.unselected);
      const label = choice.focused ? accent(choice.label) : choice.label;
      lines.push(
        `${bar}  ${cursor} ${check} ${label}${choice.hint ? ` ${muted(`— ${choice.hint}`)}` : ""}`,
      );
    }
    lines.push(bar);
    lines.push(`${bar}  ${muted("↑/↓ move · Space toggle · Enter submit · Esc cancel")}`);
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

  function renderPassword(prompt: PasswordPromptState, color: boolean): string {
    const bar = colorize(color, "gray", symbols.bar);
    const accent = (text: string): string => colorize(color, "cyan", text);
    const muted = (text: string): string => colorize(color, "gray", text);
    const lines = [
      ...promptHeaderLines(prompt.message, bar, accent),
      `${bar}  ${accent(">")} ${muted("(input hidden)")} `,
    ];
    lines.push(bar);
    lines.push(`${bar}  ${muted("input hidden · Enter submit · Esc cancel")}`);
    if (prompt.error) {
      lines.push(
        `${bar}  ${colorize(color, "yellow", `${symbols.marks.warning} ${prompt.error}`)}`,
      );
    }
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
      if (options.renderActivePrompt) return options.renderActivePrompt(event.prompt);
      if (event.prompt.kind === "autocomplete") return renderAutocomplete(event.prompt, color);
      if (event.prompt.kind === "confirm") return renderConfirm(event.prompt, color);
      if (event.prompt.kind === "select") return renderSelect(event.prompt, color);
      if (event.prompt.kind === "multiselect") return renderMultiselect(event.prompt, color);
      if (event.prompt.kind === "text") return renderText(event.prompt, color);
      if (event.prompt.kind === "password") return renderPassword(event.prompt, color);
    }
    return describeLines(event, symbols, Boolean(options.renderActivePrompt))
      .rows.map((row) => renderLine(row, color))
      .join("\n");
  }

  function settledWait(wait: WaitState): string {
    return (
      settledWaitRows(wait, symbols)
        .map((row) => renderLine(row, colors.stderr))
        .join("\n") + "\n"
    );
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
        ? `${colorize(colors.stderr, "gray", symbols.bar)}\n`
        : "";
    activePrompt = undefined;
    return `${restore}${rail}`;
  }

  /** Write a line-oriented event to its stream around the frame that stays on stderr. */
  function writeAroundFrame(stream: TerminalOutput, text: string, keepPartialLine: boolean): void {
    if (!activePrompt) {
      stream.write(text);
      return;
    }
    const erase = eraseActivePrompt();
    if (erase) stderr.write(erase);
    stream.write(text);
    // Keep a partial output line outside the frame that the next redraw erases.
    const separator =
      keepPartialLine &&
      (activePrompt.cursor || activePrompt.kind === "wait") &&
      text &&
      !text.endsWith("\n")
        ? "\n"
        : "";
    stderr.write(`${separator}${drawActivePrompt()}`);
  }

  // Keep recent log context inside the erasable frame, not in scrollback.
  function framePrefix(body: string) {
    const lines = options.frameContext?.();
    if (!lines) return "";
    let remaining = (process.stderr.rows ?? 24) - renderedRows(body, stderr.columns) - 1;
    let prefix = "";
    for (const line of lines.toReversed()) {
      remaining -= renderedRows(line, stderr.columns);
      if (remaining < 0) break;
      prefix = line + "\n" + prefix;
    }
    return prefix;
  }

  function printWait(event: WaitPrintEvent): void {
    const { wait } = event;
    if (wait.frame === undefined) {
      if (wait.status !== "closed") stderr.write(`${render(event)}\n`);
      return;
    }
    const erase = eraseActivePrompt();
    if (wait.status === "closed") {
      const wasWait = activePrompt?.kind === "wait";
      const restore = finishActivePrompt(false);
      const settled = wasWait && erase && wait.end !== "vanish" ? settledWait(wait) : "";
      if (erase || restore || settled) stderr.write(`${erase}${restore}${settled}`);
      return;
    }
    const body = render(event);
    const rendered = framePrefix(body) + body;
    const restore = activePrompt?.cursor ? "\u001b[?25h" : "";
    activePrompt = { kind: "wait", rendered, lines: renderedRows(rendered, stderr.columns) };
    stderr.write(`${erase}${restore}${drawActivePrompt()}`);
  }

  function printPrompt(event: PromptPrintEvent): void {
    const body = render(event);
    const prefix =
      event.prompt.status === "active" || event.prompt.status === "error" ? framePrefix(body) : "";
    const rendered = prefix + body;
    const erase = eraseActivePrompt();
    if (event.prompt.status === "closed") {
      const restore = finishActivePrompt(false);
      if (erase || restore) stderr.write(`${erase}${restore}`);
      return;
    }
    if (event.prompt.status === "submitted") {
      const restore = finishActivePrompt();
      stderr.write(`${erase}${restore}${rendered}\n`);
      return;
    }
    const hasCursor = event.prompt.kind === "autocomplete" || event.prompt.kind === "text";
    const restore = activePrompt?.cursor && !hasCursor ? "\u001b[?25h" : "";
    activePrompt = {
      kind: event.prompt.kind,
      rendered,
      lines: renderedRows(rendered, stderr.columns),
    };
    if (event.prompt.kind === "autocomplete" || event.prompt.kind === "text") {
      const { prompt } = event;
      const inputText = prompt.kind === "autocomplete" ? prompt.query : prompt.value;
      const header = options.renderActivePrompt
        ? "▸ " + prompt.message
        : prompt.kind === "autocomplete"
          ? `${symbols.marks.prompt}  ${prompt.message}`
          : promptHeaderLines(prompt.message, symbols.bar, (text) => text).join("\n");
      const inputPrefix = options.renderActivePrompt ? "│ › " : `${symbols.bar}  > `;
      const cursor = terminalPosition(
        `${prefix}${header}\n${inputPrefix}${inputText}`,
        stderr.columns,
      );
      // The input's trailing space resolves pending wrap at an exact right edge.
      if (cursor.column === stderr.columns) {
        cursor.row += 1;
        cursor.column = 0;
      }
      activePrompt.cursor = {
        ...cursor,
        visible: prompt.kind === "text" || prompt.phase === "input",
      };
    }
    stderr.write(`${erase}${restore}${drawActivePrompt()}`);
  }

  return {
    print(event) {
      if (event.type === "raw") {
        writeAroundFrame(event.stream === "stdout" ? stdout : stderr, event.text, false);
        return;
      }
      if (event.type === "output") {
        writeAroundFrame(stdout, outputText(event), true);
        return;
      }
      if (event.type === "wait") {
        printWait(event);
        return;
      }
      if (event.type === "prompt") {
        printPrompt(event);
        return;
      }
      if (event.type === "task" && event.update) return;
      if ((event.type === "log" || event.type === "task") && event.record.branch?.type === "group")
        return;
      const rendered = render(event);
      const stream = eventStream(event) === "stdout" ? stdout : stderr;
      if (activePrompt && event.type === "error") {
        const erase = eraseActivePrompt();
        const restore = finishActivePrompt();
        if (erase || restore) stderr.write(`${erase}${restore}`);
      }
      // A terminal child (e.g. ssh -tt) can disable the terminal's LF-to-CRLF conversion.
      const eol =
        event.type === "exec-output" && isTerminalExecEvent(event) && isTTYWriter(stream)
          ? "\r\n"
          : "\n";
      writeAroundFrame(stream, `${rendered}${eol}`, false);
    },
  };
}
