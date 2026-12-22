import type { LogHistory } from "./log-history.ts";
import { useTheme } from "./theme.ts";
import { Box, Text, useCursor, useInput, useStdin, useStdout, useWindowSize } from "ink";
import { type ReactElement, createElement, useEffect, useEffectEvent, useState } from "react";
import wrapAnsi from "wrap-ansi";
import stringWidth from "string-width";

import type { RunStore } from "./store.ts";
import { layout, railEnd, type Row, type Section, type Disclosure } from "./layout.ts";

interface Props {
  store: RunStore;
  history?: LogHistory;
  color: boolean;
  initialExpanded?: readonly number[];
  initialVerbose?: boolean;
  onInterrupt?: () => void;
}

export function RunView(props: Props): ReactElement {
  if (props.store.prompt)
    return createElement(PromptView, { prompt: props.store.prompt, color: props.color });
  return createElement(Activity, props);
}

function PromptView({
  prompt,
  color,
}: {
  prompt: NonNullable<RunStore["prompt"]>;
  color: boolean;
}): ReactElement {
  const theme = useTheme();
  const { setCursorPosition } = useCursor();
  const { columns } = useWindowSize();
  const header = "▸ " + prompt.title;
  const context = prompt.context ?? [];
  const rail = "│ ";
  const marker = prompt.editing ? "› " : "  ";
  // Match Ink's hard wrap, including a spare cell for the IME at the right edge.
  // A placeholder is visible but does not advance the caret.
  if (prompt.editing && prompt.input !== undefined) {
    const before = [
      ...context.map((line) => "✓ " + line),
      header,
      rail + marker + prompt.input + " ",
    ].join("\n");
    const lines = wrapAnsi(before, Math.max(1, columns), {
      hard: true,
      trim: false,
      wordWrap: false,
    }).split("\n");
    setCursorPosition({ x: Math.max(0, stringWidth(lines.at(-1)!) - 1), y: lines.length - 1 });
  } else setCursorPosition(undefined);
  const rows: ReactElement[] = [];
  function add(text: string, tint?: string, prefix = "", prefixTint = theme.gray) {
    rows.push(
      createElement(
        Text,
        { key: rows.length, wrap: "hard" },
        prefix && createElement(Text, { color: color ? prefixTint : undefined }, prefix),
        createElement(Text, { color: color ? tint : undefined }, text),
      ),
    );
  }
  for (const line of context) add(line, theme.strongGray, "✓ ", theme.strongGreen);
  add(header, theme.strongCyan);
  if (prompt.input !== undefined) {
    const input = marker + (prompt.input || prompt.placeholder || "") + " ";
    const tint = prompt.input ? theme.foreground : theme.gray;
    const parts = wrapAnsi(rail + input, Math.max(1, columns), {
      hard: true,
      trim: false,
      wordWrap: false,
    }).split("\n");
    let remaining = rail.length;
    for (const part of parts) {
      const gutter = part.slice(0, remaining);
      remaining -= gutter.length;
      const fill = color ? " ".repeat(Math.max(0, columns - stringWidth(part))) : "";
      rows.push(
        createElement(
          Text,
          { key: rows.length, wrap: "hard" },
          createElement(Text, { color: color ? theme.gray : undefined }, gutter),
          createElement(
            Text,
            {
              color: color ? tint : undefined,
              backgroundColor: color ? theme.elevatedSurface : undefined,
            },
            part.slice(gutter.length) + fill,
          ),
        ),
      );
    }
  }
  if (prompt.confirm !== undefined) {
    const option = (label: string, selected: boolean) =>
      createElement(
        Text,
        {
          color: color ? (selected ? theme.strongGreen : theme.gray) : undefined,
        },
        (selected ? "❯ " : "  ") + label,
      );
    rows.push(
      createElement(
        Text,
        { key: rows.length, wrap: "hard" },
        createElement(Text, { color: color ? theme.gray : undefined }, rail),
        option("(Y)es", prompt.confirm),
        "  ",
        option("(N)o", !prompt.confirm),
      ),
    );
  }
  for (const choice of prompt.choices ?? []) {
    if (prompt.multiselect) {
      const focused = choice.focused === true;
      add(
        (focused ? "❯ " : "  ") +
          (choice.selected ? "● " : "○ ") +
          choice.label +
          (choice.hint ? " — " + choice.hint : ""),
        focused ? theme.strongCyan : choice.selected ? theme.strongGreen : undefined,
        rail,
      );
    } else {
      add(
        (choice.selected ? "❯ " : "  ") + choice.label + (choice.hint ? " — " + choice.hint : ""),
        choice.selected ? theme.strongGreen : undefined,
        rail,
      );
      if (choice.selected && prompt.detailsOpen && choice.details?.length) {
        const blockWidth = Math.max(...choice.details.map((line) => stringWidth(line)));
        for (const detailLine of choice.details) {
          const padded =
            " " + detailLine + " ".repeat(Math.max(0, blockWidth - stringWidth(detailLine))) + " ";
          rows.push(
            createElement(
              Text,
              { key: rows.length, wrap: "hard" },
              createElement(Text, { color: color ? theme.gray : undefined }, rail),
              "   ",
              createElement(
                Text,
                {
                  color: color ? theme.foreground : undefined,
                  backgroundColor: color ? theme.elevatedSurface : undefined,
                },
                padded,
              ),
            ),
          );
        }
      }
    }
  }
  if (prompt.choices?.length === 0)
    add("  No matches. Keep typing or backspace.", theme.gray, rail);
  if (prompt.error) add(prompt.error, theme.strongRed, rail);
  add(prompt.help, theme.gray, "╰ ");
  return createElement(Box, { flexDirection: "column" }, rows);
}

function Activity({
  store,
  color,
  onInterrupt,
  history,
  initialExpanded,
  initialVerbose = false,
}: Props): ReactElement {
  const { columns, rows } = useWindowSize();
  const width = Math.max(1, columns);
  const [expanded, setExpanded] = useState<ReadonlySet<Disclosure>>(
    () => history?.expanded ?? new Set(initialExpanded),
  );
  const [verbose, setVerbose] = useState(history?.verbose ?? initialVerbose);
  const [outputs, setOutputs] = useState(true);
  const [focus, setFocus] = useState<Section>("logs");
  const [, redraw] = useState(0);
  const running = history?.running;
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => redraw((n) => n + 1), 100);
    return () => clearInterval(timer);
  }, [running]);
  const view = history?.timeline ? "timeline" : "tree";
  const [offset, setOffset] = useState(history?.offsets[view] ?? 0);
  useEffect(() => {
    if (!history) return;
    history.expanded = expanded;
    history.verbose = verbose;
    if (focus === "logs") history.offsets[view] = offset;
  }, [history, expanded, verbose, focus, view, offset]);

  const { lines, current } = layout(
    store,
    width,
    Math.max(1, rows - 1),
    expanded,
    verbose,
    outputs,
    focus,
    offset,
    history,
  );
  if (offset !== current.start) setOffset(current.start);
  function select(section: Section) {
    setFocus(section);
    setOffset(0);
  }
  const { stdin } = useStdin();
  const { stdout } = useStdout();
  const handleClick = useEffectEvent((y: number, cursor?: number) => {
    // The inline frame ends immediately above Ink's cursor. It may start
    // anywhere in the terminal and move up as the terminal scrolls.
    const top = cursor === undefined ? 1 : cursor - lines.length;
    const { target, branch } = lines[y - top] ?? {};
    if (target === "outputs") toggleOutputs();
    else if (branch) {
      branch.collapsed = !branch.collapsed;
      redraw((n) => n + 1);
    } else if (target !== undefined && target !== "logs") {
      setExpanded((previous) => {
        const next = new Set(previous);
        if (!next.delete(target)) next.add(target);
        return next;
      });
    }
  });
  // Ink may split SGR mouse reports into multiple key events.
  useEffect(() => {
    let pending = "";
    let timer: NodeJS.Timeout | undefined;
    let waiting: number[] = [];
    function resolveClicks(cursor?: number) {
      clearTimeout(timer);
      for (const y of waiting) handleClick(y, cursor);
      waiting = [];
    }
    function mouse(data: string) {
      const buffer = pending + data;
      const reports = buffer.split("\x1b");
      for (const report of reports.slice(1)) {
        const click = /^\[<0;\d+;(\d+)M/u.exec(report);
        if (click) {
          waiting.push(Number(click[1]));
          if (waiting.length === 1) {
            timer = setTimeout(resolveClicks, 150);
            stdout.write("\x1b[6n");
          }
        }
        const position = /^\[(\d+);\d+R/u.exec(report);
        if (position) resolveClicks(Number(position[1]));
      }
      const last = reports.at(-1)!;
      pending =
        reports.length > 1 && last.length < 32 && /^(?:\[(?:<?[\d;]*)?)?$/u.test(last)
          ? "\x1b" + last
          : "";
    }
    stdin.on("data", mouse);
    return () => {
      clearTimeout(timer);
      stdin.off("data", mouse);
    };
  }, [stdin, stdout]);

  function toggleOutputs() {
    setOutputs(!outputs);
    select(outputs ? "logs" : "outputs");
  }

  useInput((input, key) => {
    if (key.ctrl && input === "c") onInterrupt?.();
    else if (input === "p" && history) {
      history.timeline = !history.timeline;
      setOffset(history.offsets[history.timeline ? "timeline" : "tree"]);
      setFocus("logs");
      redraw((n) => n + 1);
    } else if (input === "v") {
      setVerbose((previous) => !previous);
      select("logs");
    } else if (input === "o") toggleOutputs();
    else if (key.tab) {
      if (focus === "logs" && outputs) select("outputs");
      else select("logs");
    } else if ((key.upArrow || key.pageUp) && current.more) {
      setOffset(current.start + (key.pageUp ? current.rows.length : 1));
    } else if (key.downArrow || key.pageDown || key.end) {
      setOffset(
        key.end ? 0 : Math.max(0, current.start - (key.pageDown ? current.rows.length : 1)),
      );
    }
  });

  return createElement(LogRows, { lines, width, color });
}

export function LogRows({
  lines,
  width,
  color,
}: {
  lines: Row[];
  width: number;
  color: boolean;
}): ReactElement {
  const theme = useTheme();
  return createElement(
    Box,
    { flexDirection: "column" },
    lines.map(({ render, text, rail, tree, tint, background, valueStyle, suffixStyle }, key) => {
      if (render) return createElement(Text, { key, wrap: "truncate-end" }, render());
      const body = color && suffixStyle ? text.slice(0, suffixStyle.start) : text;
      const fill =
        color && background
          ? " ".repeat(
              Math.max(0, width - stringWidth(text) - (rail?.length ?? 0) - (tree?.length ?? 0)),
            )
          : "";
      return createElement(
        Text,
        { key, wrap: "truncate-end" },
        rail && color && rail.endsWith(railEnd)
          ? createElement(
              Text,
              { color: theme.gray },
              rail.slice(0, -2),
              createElement(Text, { color: theme.railFade }, "─"),
              createElement(Text, { color: theme.subtleGray }, "╴"),
            )
          : rail && createElement(Text, { color: color ? theme.gray : undefined }, rail),
        tree && createElement(Text, { color: color ? theme.subtleGray : undefined }, tree),
        createElement(
          Text,
          {
            color: color && tint ? theme[tint] : undefined,
            backgroundColor: color && background ? theme.surface : undefined,
          },
          color && valueStyle
            ? body.slice(0, valueStyle.start)
            : body || (suffixStyle || fill ? "" : " "),
          color &&
            valueStyle &&
            createElement(Text, { color: theme[valueStyle.color] }, body.slice(valueStyle.start)),
          color &&
            suffixStyle &&
            createElement(Text, { color: theme[suffixStyle.color] }, text.slice(suffixStyle.start)),
          fill,
        ),
      );
    }),
  );
}
