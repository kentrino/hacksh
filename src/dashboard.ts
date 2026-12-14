import { stripVTControlCharacters } from "node:util";
import { Box, Text, useInput, useStdin, useWindowSize } from "ink";
import { type ReactElement, createElement, useEffect, useEffectEvent, useState } from "react";
import stringWidth from "string-width";
import wrapAnsi from "wrap-ansi";

export interface DashboardProps {
  readonly logs: readonly string[];
  readonly verbose: readonly string[];
  readonly outputs: readonly string[];
  readonly color: boolean;
  readonly commands: ReadonlySet<number>;
}

interface Row {
  text: string;
  command: boolean;
}

// Walk backwards so following a busy log only wraps the visible tail.
function windowRows(
  lines: readonly string[],
  width: number,
  height: number,
  offset: number,
  commands?: ReadonlySet<number>,
) {
  const rows: Row[] = [];
  if (!height) return { rows, start: 0, more: false };
  for (let i = lines.length - 1; i >= 0 && rows.length <= height + offset; i--) {
    const command = commands?.has(i) ?? false;
    const line = lines[i]!;
    const parts = wrapAnsi(command ? stripVTControlCharacters(line) : line, width, {
      hard: true,
      trim: false,
      wordWrap: false,
    }).split("\n");
    for (let j = parts.length - 1; j >= 0; j--) rows.push({ text: parts[j]!, command });
  }
  const start = Math.min(offset, Math.max(0, rows.length - height));
  return {
    rows: rows.slice(start, start + height).reverse(),
    start,
    more: rows.length > start + height,
  };
}

type Section = "logs" | "verbose" | "outputs";

export function Dashboard(props: DashboardProps): ReactElement {
  const { columns, rows } = useWindowSize();
  const width = Math.max(1, columns);
  const [verbose, setVerbose] = useState(false);
  const [outputs, setOutputs] = useState(true);
  const [focus, setFocus] = useState<Section>("logs");
  const [offset, setOffset] = useState(0);
  const available = Math.max(0, rows - 2);
  const share = Math.floor(available / (1 + Number(verbose) + Number(outputs)));
  const position = (section: Section) => (section === focus ? offset : 0);
  const details = windowRows(props.verbose, width, verbose ? share : 0, position("verbose"));
  const results = windowRows(
    outputs && props.outputs.length ? props.outputs.join("").replace(/\n$/u, "").split("\n") : [],
    width,
    outputs ? share : 0,
    position("outputs"),
  );
  const logs = windowRows(
    props.logs,
    width,
    available - details.rows.length - results.rows.length,
    position("logs"),
    props.commands,
  );
  const current = { logs, verbose: details, outputs: results }[focus];
  if (offset !== current.start) setOffset(current.start);
  const verboseY = rows - results.rows.length - details.rows.length - 1;
  const outputsY = rows - results.rows.length;
  function select(section: Section) {
    setFocus(section);
    setOffset(0);
  }
  const { stdin } = useStdin();
  const handleClick = useEffectEvent((y: number) => {
    if (y === verboseY) toggle("verbose");
    if (y === outputsY) toggle("outputs");
  });
  // Ink may split SGR mouse reports into multiple key events.
  useEffect(() => {
    let pending = "";
    function mouse(data: string) {
      const buffer = pending + data;
      const reports = buffer.split("\x1b");
      for (const report of reports.slice(1)) {
        const click = /^\[<0;\d+;(\d+)M/u.exec(report);
        if (click) handleClick(Number(click[1]));
      }
      const last = reports.at(-1)!;
      pending =
        reports.length > 1 && last.length < 32 && /^(?:\[(?:<[\d;]*)?)?$/u.test(last)
          ? "\x1b" + last
          : "";
    }
    stdin.on("data", mouse);
    return () => {
      stdin.off("data", mouse);
    };
  }, [stdin]);

  function toggle(section: "verbose" | "outputs") {
    if (section === "verbose") {
      setVerbose(!verbose);
      select(verbose ? "logs" : "verbose");
    } else {
      setOutputs(!outputs);
      select(outputs ? "logs" : "outputs");
    }
  }

  useInput((input, key) => {
    if (input === "v") toggle("verbose");
    else if (input === "o") toggle("outputs");
    else if (key.tab) {
      if (focus === "logs" && verbose) select("verbose");
      else if (focus !== "outputs" && outputs) select("outputs");
      else select("logs");
    } else if ((key.upArrow || key.pageUp) && current.more) {
      setOffset(current.start + (key.pageUp ? current.rows.length : 1));
    } else if (key.downArrow || key.pageDown || key.end) {
      setOffset(
        key.end ? 0 : Math.max(0, current.start - (key.pageDown ? current.rows.length : 1)),
      );
    }
  });

  const lines = logs.rows.slice();
  while (lines.length < verboseY - 1) lines.push({ text: "", command: false });
  function header(open: boolean, label: string, count: number, section: Section) {
    lines.push({
      text: `${open ? "−" : "+"} ${label} (${count})${section === focus ? " ◀" : ""}`,
      command: false,
    });
  }
  if (rows >= 2) header(verbose, "Verbose", props.verbose.length, "verbose");
  lines.push(...details.rows);
  header(outputs, "Outputs", props.outputs.length, "outputs");
  lines.push(...results.rows);
  return createElement(
    Box,
    { flexDirection: "column" },
    lines.map(({ text, command }, i) => {
      const highlight = command && props.color;
      return createElement(
        Text,
        { key: i, wrap: "truncate-end", backgroundColor: highlight ? "#444444" : undefined },
        highlight ? text + " ".repeat(Math.max(0, width - stringWidth(text))) : text || " ",
      );
    }),
  );
}
