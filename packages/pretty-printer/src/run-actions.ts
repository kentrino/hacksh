import { renderLine, type Line } from "../dist/line.js";
import { basename } from "node:path";
import { stripVTControlCharacters } from "node:util";
import type { Branch, LogHistory, RunAction } from "@hacksh/ui";
import {
  normalizeJson,
  execGroup,
  formatRunEvent,
  eventStream,
  type PrintEvent,
  type RawPrintEvent,
  type PromptPrintEvent,
  type WaitPrintEvent,
} from "@hacksh/plain-printer";

export function appendRows(
  history: LogHistory,
  rows: Line[],
  lines: string[],
  color: boolean,
  hidden = false,
) {
  // Keep whole event headings instead of the tail of a structured value.
  if (!hidden && lines[0]) {
    history.promptContext.push(lines[0]);
    if (history.promptContext.length > 3) history.promptContext.shift();
  }
  // A command argument can span multiple physical rows. Keep its prefix on the first.
  const physical = rows.flatMap((row) =>
    row.body
      .split("\n")
      .map((body, i) => (i ? { body, bodyTone: row.bodyTone } : { ...row, body })),
  );
  for (const [i, row] of physical.entries()) {
    history.append({ text: lines[i]!, render: () => renderLine(row, color) }, hidden);
  }
}

export function projectRunEvent(
  event: Exclude<PrintEvent, PromptPrintEvent | WaitPrintEvent | RawPrintEvent>,
  options: { color: boolean; hideVerbose: boolean },
  history?: LogHistory,
) {
  const update = event.type === "task" && event.update;
  if (event.type === "task") event = { type: "log", record: event.record };
  const { color, hideVerbose } = options;
  const formatted = formatRunEvent(event, color);
  const actions: RunAction[] = [];
  if (eventStream(event) === "stdout") {
    actions.push({ type: "output", text: formatted.text });
    return { actions, output: formatted.text, logs: [] };
  }
  // A single decorated entry may itself contain newlines (e.g. a command argument).
  const lines = formatted.lines.flatMap((line) => line.split("\n"));
  const hidden =
    hideVerbose &&
    event.type === "log" &&
    (event.record.level === "debug" || event.record.level === "trace");

  if (history && !update) appendRows(history, formatted.rows, lines, color, hidden);
  let parent: Branch | undefined;
  if (history && event.type === "log") {
    const { scope, branch, message, timestamp } = event.record;
    const ensure = (id: string, name: string) => {
      const exists = history.branches.has(id);
      const node = history.register({ id, name }, parent);
      if (!exists) actions.push({ type: "message", title: name, branch: node, parent });
      return node;
    };
    for (const part of scope ?? []) parent = ensure(part.id, part.name);
    if (update && parent) {
      parent.progress = stripVTControlCharacters(message).replace(/[\r\n]+/gu, " ");
      return { actions, output: undefined, logs: [] };
    }
    if (branch) {
      const node = ensure(branch.id, message);
      if (branch.type === "step-start") {
        node.started = timestamp;
        history.running++;
      } else if (branch.type === "step-end") history.finish(node, branch);
      return { actions, output: undefined, logs: lines };
    }
  }
  const [first = ""] =
    parent && event.type === "log"
      ? formatRunEvent(
          { ...event, record: { ...event.record, scope: undefined, category: [] } },
          color,
        ).lines
      : lines;
  if (event.type === "log") {
    const { record } = event;
    const [headline = "", ...details] = record.message.split("\n");
    const title = record.level === "info" && record.kind === "message" ? headline : first;
    const fields = Object.keys(record.properties).length
      ? (normalizeJson(record.properties) as Record<string, unknown>)
      : undefined;
    if (!fields && !details.length && record.level === "info")
      details.push(
        [record.category.join(":"), new Date(record.timestamp).toISOString()]
          .filter(Boolean)
          .join(" · "),
      );
    actions.push(
      hidden
        ? { type: "verbose", parent, text: title, details, fields }
        : {
            type: "message",
            parent,
            title: record.kind === "success" ? stripVTControlCharacters(first) : title,
            completed: record.kind === "success",
            details,
            fields,
          },
    );
  } else if (event.type === "exec" && event.phase === "start") {
    actions.push({
      type: "command",
      id: execGroup(event) ?? event,
      name: stripVTControlCharacters(basename(event.command.file)),
      invocation: stripVTControlCharacters(first),
      details: formatted.rawLines
        .flatMap((line) => line.split("\n"))
        .slice(1)
        .map(stripVTControlCharacters),
    });
  } else if (event.type === "exec-output") {
    actions.push({ type: "line", id: execGroup(event), text: event.text });
  } else {
    for (const title of lines) actions.push({ type: "message", title });
  }

  return { actions, output: undefined, logs: hidden ? [] : lines };
}
