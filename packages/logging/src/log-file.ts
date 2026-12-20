import { closeSync, mkdirSync, openSync, writeFileSync } from "node:fs";
import { LogQueue } from "./log-queue.ts";
import { mkdir, open, type FileHandle } from "node:fs/promises";
import { dirname, join } from "node:path";
import { inspect, stripVTControlCharacters } from "node:util";
import { normalizeJson } from "@hacksh/shared";
import { type LogPrinter, type LogPrintEvent } from "@hacksh/logger-contract";
import {
  formatInvalidValue,
  meetsLogLevel,
  validateLogLevel,
  type LogLevel,
  type LogLevelInput,
  type LogRecord,
} from "./logger.ts";

export type LogFileFormat = "jsonl" | "text";

export interface LogRunInfo {
  /** Resolved command category segments (e.g. ["mycli", "deploy"]). */
  readonly category: readonly string[];
  /** Invocation start time. */
  readonly startedAt: Date;
  /** Current process ID. */
  readonly pid: number;
}

interface LogDestinationBase {
  /** File output format. Defaults to "jsonl". */
  format?: LogFileFormat;
  /**
   * Minimum log level written to this destination. Defaults to `"trace"`.
   * Accepts `"warn"` as an alias for `"warning"`.
   * `step` and `success` records emit at `"info"` level (shown at `"info"`, suppressed at `"warning"` and above).
   */
  level?: LogLevelInput;
}

export interface LogFileDestination extends LogDestinationBase {
  /** Write logs to a single file path. */
  file: string;
  /** Append to an existing file instead of truncating it. Defaults to true. */
  append?: boolean;
  dir?: never;
  filename?: never;
}

export interface LogDirDestination extends LogDestinationBase {
  /** Write logs to a per-invocation file inside this directory. */
  dir: string;
  /** Custom filename (or builder) inside `dir`. Defaults to `<date>-<seconds>-<category>-<pid>.<ext>`. */
  filename?: string | ((info: LogRunInfo) => string);
  file?: never;
  append?: never;
}

export type LogDestination = LogFileDestination | LogDirDestination;

export interface FileLogPrinter extends LogPrinter {
  print(event: LogPrintEvent): Promise<void>;
  /** Wait for pending writes and close the file handle. */
  close(): Promise<void>;
}

export interface FileLogPrinterOptions {
  /** Defaults to sync in hacksh/logging and async in hacksh/printer. Flush async writes before exit. */
  mode?: "sync" | "async";
  /** Invocation metadata used when generating per-run filenames for `dir` destinations. */
  runInfo?: LogRunInfo | (() => LogRunInfo);
}

const MAX_COLLISION_ATTEMPTS = 1000;

function validateFormat(value: unknown, source: string): LogFileFormat {
  if (value === undefined) return "jsonl";
  if (value === "jsonl" || value === "text") return value;
  throw new TypeError(
    `Invalid ${source} value ${formatInvalidValue(value)}; expected jsonl or text`,
  );
}

function validateFilename(value: unknown, source: string): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw new TypeError(`Invalid ${source} value; expected a non-empty filename`);
  }
  if (value === "." || value === ".." || value.includes("/") || value.includes("\\")) {
    throw new TypeError(
      `Invalid ${source} value ${formatInvalidValue(value)}; filename must not contain path separators or traversal segments`,
    );
  }
  return value;
}

export function validateDestination(
  destination: unknown,
  index?: number,
): LogDestination & { level: LogLevel } {
  const prefix = index === undefined ? "log" : `log[${index}]`;
  if (typeof destination !== "object" || destination === null || Array.isArray(destination)) {
    throw new TypeError(`Invalid ${prefix} destination; expected an object with file or dir`);
  }
  const candidate = destination as Record<string, unknown>;
  const hasFile = candidate.file !== undefined;
  const hasDir = candidate.dir !== undefined;
  if (hasFile === hasDir) {
    throw new TypeError(
      `Invalid ${prefix} destination; specify exactly one of \`file\` or \`dir\``,
    );
  }
  const format = validateFormat(candidate.format, `${prefix}.format`);
  const level = validateLogLevel(candidate.level, `${prefix}.level`) ?? "trace";

  if (hasFile) {
    if (typeof candidate.file !== "string" || candidate.file.trim() === "") {
      throw new TypeError(`Invalid ${prefix}.file value; expected a non-empty file path`);
    }
    if (candidate.append !== undefined && typeof candidate.append !== "boolean") {
      throw new TypeError(`Invalid ${prefix}.append value; expected a boolean`);
    }
    if (candidate.filename !== undefined) {
      throw new TypeError(
        `Invalid ${prefix} destination; \`filename\` can only be used with \`dir\``,
      );
    }
    return {
      file: candidate.file,
      append: candidate.append ?? true,
      format,
      level,
    };
  }

  if (typeof candidate.dir !== "string" || candidate.dir.trim() === "") {
    throw new TypeError(`Invalid ${prefix}.dir value; expected a non-empty directory path`);
  }
  if (candidate.append !== undefined) {
    throw new TypeError(`Invalid ${prefix} destination; \`append\` can only be used with \`file\``);
  }
  let filename: LogDirDestination["filename"];
  if (candidate.filename !== undefined) {
    if (typeof candidate.filename === "function") {
      filename = candidate.filename as (info: LogRunInfo) => string;
    } else {
      filename = validateFilename(candidate.filename, `${prefix}.filename`);
    }
  }
  return {
    dir: candidate.dir,
    ...(filename === undefined ? {} : { filename }),
    format,
    level,
  };
}

function sanitizeSegment(segment: string): string {
  const cleaned = segment.replace(/[^a-zA-Z0-9._-]+/g, "-").replace(/^-+|-+$/g, "");
  return cleaned;
}

function defaultRunFilenameParts(
  info: LogRunInfo,
  format: LogFileFormat,
): { stem: string; ext: string } {
  const date = info.startedAt.toISOString().slice(0, 10);
  const unixSeconds = Math.floor(info.startedAt.getTime() / 1000);
  const secondsOfDay = String(((unixSeconds % 86400) + 86400) % 86400).padStart(5, "0");
  const category = info.category
    .map(sanitizeSegment)
    .filter((segment) => segment.length > 0)
    .join("-");
  const label = category || "run";
  const ext = format === "text" ? "log" : "jsonl";
  return { stem: `${date}-${secondsOfDay}-${label}-${info.pid}`, ext };
}

function safelyInspect(value: unknown): string {
  if (typeof value === "string") return stripVTControlCharacters(value);
  try {
    return stripVTControlCharacters(
      inspect(value, {
        breakLength: 80,
        colors: false,
        compact: false,
        depth: null,
        sorted: true,
      }),
    );
  } catch {
    return "[Unserializable]";
  }
}

export function formatLogRecordJsonl(record: LogRecord): string {
  try {
    return `${JSON.stringify(normalizeJson(record))}\n`;
  } catch {
    return `${JSON.stringify({
      level: record.level,
      kind: record.kind,
      category: record.category,
      message: stripVTControlCharacters(record.message),
      timestamp: record.timestamp,
      serializationError: "Log record could not be serialized",
    })}\n`;
  }
}

export function formatLogRecordText(record: LogRecord): string {
  const timestamp = new Date(record.timestamp).toISOString();
  const level = record.level.toUpperCase();
  const category =
    record.category.length > 0
      ? `[${record.category.map((part) => stripVTControlCharacters(part)).join(":")}] `
      : "";
  const messageLines = stripVTControlCharacters(record.message).split("\n");
  const lines = [`${timestamp} ${level} ${category}${messageLines[0] ?? ""}`];
  for (const continuation of messageLines.slice(1)) {
    lines.push(`  ${continuation}`);
  }
  for (const key of Object.keys(record.properties).sort()) {
    const rendered =
      `  ${stripVTControlCharacters(key)}: ${safelyInspect(record.properties[key])}`.split("\n");
    lines.push(rendered[0] ?? "");
    for (const continuation of rendered.slice(1)) {
      lines.push(`    ${continuation}`);
    }
  }
  return `${lines.join("\n")}\n`;
}

function isExistsError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === "EEXIST"
  );
}

function* destinationPaths(destination: LogDestination, runInfo: LogRunInfo) {
  if (destination.file !== undefined) {
    yield { path: destination.file, flags: destination.append === false ? "w" : "a" };
    return;
  }
  if (destination.filename !== undefined) {
    const name =
      typeof destination.filename === "function"
        ? destination.filename(runInfo)
        : destination.filename;
    yield { path: join(destination.dir, validateFilename(name, "log.filename")), flags: "a" };
    return;
  }
  const { stem, ext } = defaultRunFilenameParts(runInfo, destination.format ?? "jsonl");
  for (let attempt = 0; attempt < MAX_COLLISION_ATTEMPTS; attempt++) {
    const suffix = attempt === 0 ? "" : "-" + attempt;
    yield { path: join(destination.dir, stem + suffix + "." + ext), flags: "wx" };
  }
  throw new Error("Could not create a unique log file in " + destination.dir);
}

function openSyncDestination(destination: LogDestination, runInfo: LogRunInfo) {
  for (const { path, flags } of destinationPaths(destination, runInfo)) {
    try {
      return openSync(path, flags);
    } catch (error) {
      if (flags !== "wx" || !isExistsError(error)) throw error;
    }
  }
  throw new Error("Missing log destination");
}

async function openAsyncDestination(destination: LogDestination, runInfo: LogRunInfo) {
  for (const { path, flags } of destinationPaths(destination, runInfo)) {
    try {
      return await open(path, flags);
    } catch (error) {
      if (flags !== "wx" || !isExistsError(error)) throw error;
    }
  }
  throw new Error("Missing log destination");
}

/** Create a printer that writes structured log events to a file or per-run directory. */
export function createFileLogPrinter(
  destination: LogDestination,
  options: FileLogPrinterOptions = {},
): FileLogPrinter {
  const validated = validateDestination(destination);
  const format = validated.format ?? "jsonl";
  const minLevel = validated.level;
  let handle: FileHandle | undefined;
  let fd: number | undefined;
  const directory = validated.file !== undefined ? dirname(validated.file) : validated.dir;
  const asyncMode = options.mode === "async";

  const getRunInfo = (record: LogRecord): LogRunInfo => {
    if (typeof options.runInfo === "function") return options.runInfo();
    if (options.runInfo) return options.runInfo;
    return {
      category: record.category,
      startedAt: new Date(record.timestamp),
      pid: process.pid,
    };
  };

  async function writeAsync(record: LogRecord, line: string) {
    if (!handle) {
      await mkdir(directory, { recursive: true });
      handle = await openAsyncDestination(validated, getRunInfo(record));
    }
    await handle.writeFile(line, "utf8");
  }

  const writes = new LogQueue(({ record }) => {
    if (!meetsLogLevel(record.level, minLevel)) return;
    const line = format === "text" ? formatLogRecordText(record) : formatLogRecordJsonl(record);
    if (asyncMode) return writeAsync(record, line);
    if (fd === undefined) {
      mkdirSync(directory, { recursive: true });
      fd = openSyncDestination(validated, getRunInfo(record));
    }
    writeFileSync(fd, line, "utf8");
  });
  let closing: Promise<void> | undefined;
  return Object.assign(writes, { close: () => (closing ??= finish()) });
  async function finish() {
    await writes.stop();
    if (fd !== undefined) closeSync(fd);
    await handle?.close();
  }
}
