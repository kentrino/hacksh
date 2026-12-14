import { stripVTControlCharacters } from "node:util";
import wrap from "wrap-ansi";
import type { RunStore } from "./store.ts";

export type Section = "logs" | "verbose" | "outputs";
export type Disclosure = number | `field:${string}`;
export interface Row {
  text: string;
  target?: Disclosure | Section;
  rail?: string;
  tint?: string;
  valueStyle?: { start: number; color: string };
  background?: boolean;
}
export const completedText = "#c9cbd0";
const spinner = "⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏";
const quiet = "#777c86";
const grey = "#92969e";
const options = { hard: true, trim: false, wordWrap: false };
function branches(lines: readonly string[], width: number, target: Row["target"]): Row[] {
  const parts = lines.flatMap((text) => wrap(text, Math.max(1, width - 3), options).split("\n"));
  return parts.map((text, i) => ({ text, target, rail: i === parts.length - 1 ? "╰─ " : "│  " }));
}

function fieldColor(value: unknown, open: boolean): string {
  if (open) return quiet;
  if (value === null) return "#969ba6";
  if (Array.isArray(value)) return "#c1a2f7";
  switch (typeof value) {
    case "string":
      return "#90d7ac";
    case "number":
      return "#efba79";
    case "boolean":
      return "#ef9fba";
    default:
      return "#75c7e5";
  }
}

// Paths use sibling positions, so punctuation in a key cannot alias another path.
function fieldRows(
  fields: object,
  parent: Disclosure,
  expanded: ReadonlySet<Disclosure>,
  width: number,
  prefix = "",
): Row[] {
  const rows: Row[] = [];
  const entries = Object.entries(fields);
  entries.forEach(([key, value], i) => {
    const last = i === entries.length - 1;
    const path: Disclosure = typeof parent === "number" ? `field:${parent}/${i}` : `${parent}/${i}`;
    const nested = value !== null && typeof value === "object";
    const count = nested ? Object.keys(value).length : 0;
    const open = count > 0 && expanded.has(path);
    const label = Array.isArray(fields) ? `[${key}]` : key;
    const summary = nested
      ? Array.isArray(value)
        ? `[${count || ""}]`
        : `{${count || ""}}`
      : String(value);
    const keyText = stripVTControlCharacters(label)
      .replace(/[\r\n\t]/gu, " ")
      .normalize();
    const heading = (count ? (open ? "▾ " : "▸ ") : "") + keyText + ": ";
    const text = heading + stripVTControlCharacters(summary).replaceAll("\t", "  ");
    const color = fieldColor(value, open);
    let remaining = heading.length;
    const next = prefix + (last ? "   " : "│  ");
    const cap = Math.max(0, width - 6);
    const parts = wrap(text, Math.max(1, width - Math.min(cap, prefix.length + 3)), options).split(
      "\n",
    );
    parts.forEach((part, j) => {
      const rail = j === 0 ? prefix + (last ? "╰─ " : "│  ") : next;
      rows.push({
        text: part,
        tint: "#b2b8c2",
        valueStyle: { start: Math.min(remaining, part.length), color },
        rail: rail.slice(Math.max(0, rail.length - cap)),
        target: count ? path : undefined,
      });
      remaining = Math.max(0, remaining - part.length);
    });
    if (open) rows.push(...fieldRows(value, path, expanded, width, next));
  });
  return rows;
}

function entryRows(
  store: RunStore,
  index: Disclosure,
  entry: RunStore["entries"][number] | RunStore["verbose"][number],
  width: number,
  opened: ReadonlySet<Disclosure>,
): Row[] {
  const expanded = opened.has(index);
  if (entry.type === "line") {
    return wrap("│  " + entry.text, width, options)
      .split("\n")
      .map((text) => ({ text, background: true, tint: grey }));
  }
  if (entry.type === "wait") {
    const active = entry.status === "active";
    const success = entry.status === "done";
    const mark = active ? spinner[entry.frame % spinner.length] : success ? "✓" : "×";
    return wrap(mark + " " + entry.message, width, options)
      .split("\n")
      .map((text, i) => ({
        text,
        tint: active ? "#62dbe7" : success ? "#82e6ac" : "#ef9fba",
        valueStyle: { start: i === 0 ? 1 : 0, color: active ? "#e2e5ed" : completedText },
      }));
  }
  const command = entry.type === "command";
  const title = command
    ? (entry.status === "done" ? "✓ " : entry.status === "failed" ? "× " : "Running ") + entry.name
    : entry.type === "verbose"
      ? entry.text
      : entry.title;
  const fields = command ? undefined : entry.fields;
  const target = command || entry.details?.length || fields ? index : undefined;
  const completed = command ? entry.status === "done" : entry.type === "message" && entry.completed;
  const mark = target === undefined || completed ? "" : expanded ? "▾ " : "▸ ";
  const rows: Row[] = wrap(mark + title, width, options)
    .split("\n")
    .map((text, i) => ({
      text,
      target,
      tint:
        command && entry.status === "failed"
          ? "#ef9fba"
          : command || completed
            ? "#82e6ac"
            : undefined,
      valueStyle: completed
        ? { start: i === 0 ? mark.length + 1 : 0, color: completedText }
        : undefined,
    }));
  if (command) {
    const rail = expanded ? "│  " : "   ";
    rows.push({ text: entry.invocation, rail, target, tint: quiet });
    const history = store.history.get(entry.id)!;
    const tail = history.slice(expanded ? -5 : -1);
    tail.forEach((text, i) => {
      const last = i === tail.length - 1;
      rows.push({
        text: stripVTControlCharacters(text),
        target,
        background: true,
        tint: last ? grey : quiet,
        rail: expanded && last && !entry.details?.length ? "╰─ " : rail,
      });
    });
    if (expanded && !tail.length && !entry.details?.length) rows[rows.length - 1]!.rail = "╰─ ";
  }
  if (expanded && entry.details?.length) {
    const details = branches(entry.details, width, index);
    if (fields) details[details.length - 1]!.rail = "│  ";
    rows.push(...details);
  }
  if (expanded && fields) rows.push(...fieldRows(fields, index, opened, width));
  return rows;
}

// Walk backwards and wrap only rows needed for the viewport, including one lookahead.
function page(count: number, read: (i: number) => Row[], height: number, offset: number) {
  let end = count;
  let size = 0;
  const groups: Row[][] = [];
  while (height > 0 && end > 0 && size <= height + offset) {
    const group = read(--end);
    size += group.length;
    groups.push(group);
  }
  const start = Math.min(offset, Math.max(0, size - height));
  return {
    rows: groups
      .reverse()
      .flat()
      .slice(Math.max(0, size - start - height), size - start),
    start,
    more: size > height + start,
  };
}
export function layout(
  store: RunStore,
  width: number,
  height: number,
  expanded: ReadonlySet<Disclosure>,
  verbose: boolean,
  outputs: boolean,
  focus: Section,
  offset: number,
) {
  const available = Math.max(0, height - 2);
  const share = Math.floor(available / (1 + Number(verbose) + Number(outputs)));
  const position = (name: Section) => (focus === name ? offset : 0);
  const details = page(
    store.verbose.length,
    (i) => {
      const group = entryRows(
        store,
        `field:v${i}`,
        store.verbose[i]!,
        Math.max(1, width - 3),
        expanded,
      );
      return group.map((row, j) => ({
        ...row,
        rail:
          (i === store.verbose.length - 1 && j === group.length - 1 ? "╰─ " : "│  ") +
          (row.rail ?? ""),
      }));
    },
    verbose ? share : 0,
    position("verbose"),
  );
  const outputLines =
    outputs && store.outputs.length ? store.outputs.join("").replace(/\n$/u, "").split("\n") : [];
  const results = page(
    outputLines.length,
    (i) => {
      const group = branches([outputLines[i]!], width, "outputs");
      if (i < outputLines.length - 1) group[group.length - 1]!.rail = "│  ";
      return group;
    },
    share,
    position("outputs"),
  );
  const logHeight = available - details.rows.length - results.rows.length;
  const logs = page(
    store.entries.length,
    (i) => entryRows(store, i, store.entries[i]!, width, expanded),
    logHeight,
    position("logs"),
  );
  const current = { logs, verbose: details, outputs: results }[focus];
  const lines = logs.rows.slice();
  function header(target: Section, open: boolean, label: string, count: number) {
    lines.push({
      target,
      text: `${open ? "▾" : "▸"} ${label} (${count})${focus === target ? " ◀" : ""}`,
      tint: target === "outputs" ? "#62dbe7" : grey,
    });
  }
  if (height >= 2) header("verbose", verbose, "Verbose", store.verbose.length);
  lines.push(...details.rows);
  header("outputs", outputs, "Outputs", store.outputs.length);
  lines.push(...results.rows);
  return { lines, current };
}
