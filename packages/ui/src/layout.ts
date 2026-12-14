import type { Theme } from "@hacksh/theme";
import { stripVTControlCharacters } from "node:util";
import wrap from "wrap-ansi";
import type { RunStore } from "./store.ts";

export type Section = "logs" | "verbose" | "outputs";
export type Disclosure = number | `field:${string}`;
export interface Row {
  text: string;
  target?: Disclosure | Section;
  rail?: string;
  tree?: string;
  countStyle?: { start: number; color: keyof Theme };
  tint?: keyof Theme;
  valueStyle?: { start: number; color: keyof Theme };
  background?: boolean;
}

const spinner = "⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏";

const options = { hard: true, trim: false, wordWrap: false };
export const railEnd = "╰─╴";
function closingRail(target: Row["target"]): Row {
  return { text: "", rail: railEnd, target };
}

function branches(
  lines: readonly string[],
  width: number,
  target: Row["target"],
  close = true,
): Row[] {
  const parts = lines.flatMap((text) => wrap(text, Math.max(1, width - 3), options).split("\n"));
  return parts.map((text, i) => ({
    text,
    target,
    rail: close && i === parts.length - 1 ? "╰─ " : "│  ",
  }));
}

function fieldColor(value: unknown, open: boolean): keyof Theme {
  if (open) return "gray";
  if (value === null) return "gray";
  if (Array.isArray(value)) return "magenta";
  switch (typeof value) {
    case "string":
      return "green";
    case "number":
      return "yellow";
    case "boolean":
      return "red";
    default:
      return "blue";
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
    const next = !prefix ? "" : prefix + (last ? "  " : "│ ");
    const indent = count ? "" : "  ";
    const cap = Math.max(0, width - 6);
    const parts = wrap(
      text,
      Math.max(1, width - Math.min(cap, next.length + indent.length)),
      options,
    ).split("\n");
    parts.forEach((part, j) => {
      const rail = (prefix && j === 0 && last ? prefix + "╰ " : next) + indent;
      rows.push({
        text: part,
        tint: "strongGray",
        valueStyle: { start: Math.min(remaining, part.length), color },
        rail: "│  ",
        tree: rail.slice(Math.max(0, rail.length - cap)),
        target: count ? path : undefined,
      });
      remaining = Math.max(0, remaining - part.length);
    });
    if (open) rows.push(...fieldRows(value, path, expanded, width, next || "  "));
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
      .map((text) => ({ text, background: true, tint: "logText" }));
  }
  if (entry.type === "wait") {
    const active = entry.status === "active";
    const success = entry.status === "done";
    const mark = active ? spinner[entry.frame % spinner.length] : success ? "✓" : "×";
    return wrap(mark + " " + entry.message, width, options)
      .split("\n")
      .map((text, i) => ({
        text,
        tint: active ? "strongCyan" : success ? "strongGreen" : "strongRed",
        valueStyle: { start: i === 0 ? 1 : 0, color: active ? "foreground" : "strongGray" },
      }));
  }
  const command = entry.type === "command";
  const title = command
    ? (entry.status === "done" ? "✓ " : entry.status === "failed" ? "× " : "Running ") + entry.name
    : entry.type === "verbose"
      ? entry.text
      : entry.title;
  const fields = command ? undefined : entry.fields;
  const count = fields ? Object.keys(fields).length : 0;
  const target = command || entry.details?.length || count ? index : undefined;
  const completed = command ? entry.status === "done" : entry.type === "message" && entry.completed;
  const mark = target === undefined || (completed && !count) ? "" : expanded ? "▾ " : "▸ ";
  const badge = count ? `{${count}}` : "";
  const rows: Row[] = wrap(mark + title + (badge ? " " + badge : ""), width, options)
    .split("\n")
    .map((text, i) => ({
      text,
      target,
      tint:
        command && entry.status === "failed"
          ? "strongRed"
          : command || completed
            ? "strongGreen"
            : undefined,
      valueStyle: completed
        ? { start: i === 0 ? mark.length + 1 : 0, color: "strongGray" }
        : undefined,
    }));
  if (fields && badge) {
    const color = fieldColor(fields, expanded);
    // The badge may wrap across multiple rows in a narrow terminal.
    let remaining = badge.length;
    for (let i = rows.length - 1; i >= 0 && remaining > 0; i--) {
      const row = rows[i]!;
      row.countStyle = { start: Math.max(0, row.text.length - remaining), color };
      remaining -= row.text.length;
    }
  }
  if (command) {
    const rail = expanded ? "│  " : "   ";
    rows.push({ text: entry.invocation, rail, target, tint: "gray" });
    const history = store.history.get(entry.id)!;
    const tail = expanded ? history.slice(-5) : completed ? [] : history.slice(-1);
    tail.forEach((text, i) => {
      const last = i === tail.length - 1;
      rows.push({
        text: stripVTControlCharacters(text),
        target,
        background: true,
        tint: last ? "logText" : "gray",
        rail,
      });
    });
  }
  if (expanded && entry.details?.length) {
    rows.push(...branches(entry.details, width, index, !command && !count));
  }
  if (expanded && count && fields)
    rows.push(...fieldRows(fields, index, opened, Math.max(1, width - 3)));
  if (expanded && (command || count)) rows.push(closingRail(index));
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
  function sectionPage(target: "verbose" | "outputs", count: number, read: (i: number) => Row[]) {
    // On very short screens keep the last content row visible.
    const footer = count && share >= 2 ? [closingRail(target)] : [];
    const content = page(count, read, share - footer.length, position(target));
    return { ...content, footer };
  }
  const details = sectionPage("verbose", verbose ? store.verbose.length : 0, (i) => {
    const group = entryRows(
      store,
      `field:v${i}`,
      store.verbose[i]!,
      Math.max(1, width - 3),
      expanded,
    );
    return group.map((row) => ({
      ...row,
      rail: "│  " + (row.rail ?? ""),
    }));
  });
  const outputLines =
    outputs && store.outputs.length ? store.outputs.join("").replace(/\n$/u, "").split("\n") : [];
  const results = sectionPage("outputs", outputLines.length, (i) =>
    branches([outputLines[i]!], width, "outputs", false),
  );
  const logHeight =
    available -
    details.rows.length -
    details.footer.length -
    results.rows.length -
    results.footer.length;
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
      text: `${open ? "▾" : "▸"} ${label} (${count})`,
      tint: target === "outputs" ? "strongCyan" : "gray",
    });
  }
  if (height >= 2) header("verbose", verbose, "Verbose", store.verbose.length);
  lines.push(...details.rows, ...details.footer);
  header("outputs", outputs, "Outputs", store.outputs.length);
  lines.push(...results.rows, ...results.footer);
  return { lines, current };
}
