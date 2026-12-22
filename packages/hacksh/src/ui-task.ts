import { randomUUID } from "node:crypto";
import { loggerPath, type Logger, type LogRecord } from "@hacksh/logging";
import type { Printer, PrintStream } from "@hacksh/plain-printer";

/** Initial metadata printed under the task title. */
export interface TaskOptions {
  details?: Readonly<Record<string, string>>;
}

/** A display branch. Closing it skips open children. Further writes throw. */
export interface Task {
  /** Start a nested branch. */
  task(title: string, options?: TaskOptions): Task;
  /** Append a persistent diagnostic. Stream identifies its source. */
  line(text: string, options?: { stream?: PrintStream }): void;
  /** Replace transient status in the live tree only. */
  update(message: string): void;
  success(message?: string): void;
  fail(message?: string): void;
  skip(message?: string): void;
}

type Scope = NonNullable<LogRecord["scope"]>;

/** A task is a display branch. Its lines never become file log records. */
export function taskTree(printer: Printer, logger: () => Logger) {
  const roots = new Set<Task>();
  function start(
    title: string,
    options: TaskOptions = {},
    parent = loggerPath(logger()),
    siblings = roots,
  ): Task {
    const id = randomUUID();
    const children = new Set<Task>();
    const path = [...parent, { id, name: title }];
    const started = performance.now();
    let closed = false;
    function emit(
      scope: Scope,
      message: string,
      {
        branch,
        stream,
        update,
        failed,
      }: {
        branch?: LogRecord["branch"];
        stream?: PrintStream;
        update?: boolean;
        failed?: boolean;
      } = {},
    ) {
      void printer.print({
        type: "task",
        ...(update && { update: true }),
        ...(stream && { stream }),
        record: {
          scope,
          ...(branch && { branch }),
          message,
          rawMessage: message,
          category: [],
          timestamp: Date.now(),
          properties: {},
          level: failed || (branch?.type === "step-end" && !branch.success) ? "error" : "info",
          kind: branch ? "step" : "message",
        },
      });
    }
    function check() {
      if (closed) throw new Error("Task already ended");
    }
    function end(status: "success" | "failure" | "skipped", message?: string) {
      check();
      for (const child of children) child.skip();
      if (message) emit(path, message, { failed: status === "failure" });
      closed = true;
      siblings.delete(handle);
      emit(parent, title, {
        branch: {
          type: "step-end",
          id,
          success: status !== "failure",
          ...(status === "skipped" && { skipped: true }),
          durationMs: Math.round(performance.now() - started),
        },
      });
    }
    const handle: Task = {
      task(name, spec) {
        check();
        return start(name, spec, path, children);
      },
      line(text, opts) {
        check();
        emit(path, text, { stream: opts?.stream });
      },
      update(message) {
        check();
        emit(path, message, { update: true });
      },
      success: (message) => end("success", message),
      fail: (message) => end("failure", message),
      skip: (message) => end("skipped", message),
    };
    siblings.add(handle);
    emit(parent, title, { branch: { type: "step-start", id } });
    for (const [key, value] of Object.entries(options.details ?? {}))
      handle.line(key + ": " + value);
    return handle;
  }
  return {
    task: (title: string, options?: TaskOptions) => start(title, options),
    settle() {
      for (const task of roots) task.skip();
    },
  };
}
