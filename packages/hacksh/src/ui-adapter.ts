import { basename } from "node:path";
import { usageSections } from "@hacksh/help";
import {
  createPlainPrinter,
  renderPlainHelp,
  errorNotice,
  execGroup,
  formatExecCommand,
  type Printer,
  type TerminalMode,
  type UsagePrintEvent,
} from "@hacksh/plain-printer";
import type { ExecContext } from "@hacksh/runtime";
import type { Logger } from "@hacksh/logging";
import type { OutputOptions } from "./output-policy.ts";
import { renderingOf } from "./ui-binding.ts";
import type { Task, UI } from "./ui.ts";

export function withUIStreams(options: OutputOptions): OutputOptions {
  const rendering = renderingOf(options.ui);
  if (rendering?.kind !== "plain") return options;
  const { stdout, stderr } = rendering.options;
  return {
    ...options,
    ...(stdout && !options.stdout && { stdout }),
    ...(stderr && !options.stderr && { stderr }),
  };
}

export function externalUI(options: OutputOptions) {
  return renderingOf(options.ui) ? undefined : options.ui;
}

// A custom UI supplies its own display operations. The runner still owns
// filtering, scope identity and the unfiltered file log branch.
function logTarget(logger: Logger): Printer {
  const scopes = new Map<string, Logger>();
  return {
    print(event) {
      if (event.type !== "log") return;
      const { scope, branch, level, kind, rawMessage, properties } = event.record;
      let target = logger;
      for (const { id, name } of scope ?? []) {
        const child: Logger = scopes.get(id) ?? target.group(name);
        scopes.set(id, child);
        target = child;
      }
      if (branch?.type === "group" || branch?.type === "step-start") {
        scopes.set(branch.id, target.group(rawMessage));
        return;
      }
      if (branch?.type === "step-end") {
        scopes.delete(branch.id);
        const details = { ...properties, durationMs: branch.durationMs };
        if (branch.success) target.success(rawMessage, details);
        else target.error(rawMessage, details);
        return;
      }
      if (kind === "step") target.step(rawMessage, properties);
      else if (kind === "success") target.success(rawMessage, properties);
      else target[level === "warning" ? "warn" : level](rawMessage, properties);
    },
  };
}

export function invocationPrinter(options: OutputOptions, mode: TerminalMode): Printer | undefined {
  if (!options.ui) return options.printer;
  const rendering = renderingOf(options.ui);
  if (!rendering) return logTarget(options.ui.logger);
  if (rendering.kind === "live") return undefined;
  if (rendering.kind === "custom") return rendering.printer;
  return createPlainPrinter({
    color: mode.color,
    ...rendering.options,
    ...(options.stdout && { stdout: options.stdout }),
    ...(options.stderr && { stderr: options.stderr }),
  });
}

async function helpText(event: UsagePrintEvent, ui: UI, options: OutputOptions) {
  const caps = ui.capabilities[event.stream];
  if (ui.capabilities.rich && event.stream === "stdout") {
    const { renderHelp } = await import("@hacksh/pretty-printer");
    return (
      renderHelp(
        event.usage,
        usageSections(event.usage, true),
        caps.color,
        options.env ?? process.env,
        caps.columns || 80,
      ) + "\n"
    );
  }
  const rendering = renderingOf(options.ui);
  const symbols = rendering?.kind === "plain" ? rendering.options.symbols : undefined;
  return renderPlainHelp(event, caps.color, symbols);
}

/** Translate CLI reports before entering the UI queue. Never enqueue recursively. */
export function reports(ui: UI, options: OutputOptions, fallback: Printer): Printer {
  return {
    async print(event) {
      switch (event.type) {
        case "usage":
          return ui.raw(await helpText(event, ui, options), { stream: event.stream });
        case "version":
          return ui.output.println(event.version);
        case "error":
          return ui.notice(errorNotice(event.error));
        default:
          return fallback.print(event);
      }
    },
  };
}

/** Children only see the runtime's redacted command and line events. */
export function execDisplay(
  ui: UI,
  drain: () => Promise<void>,
): Pick<ExecContext, "print" | "onCommandEnd"> {
  const tasks = new WeakMap<object, Task>();
  return {
    print(event) {
      const id = execGroup(event) ?? event;
      if (event.type === "exec") {
        const { file, cwd } = event.command;
        const title = basename(file) || file;
        const command = formatExecCommand(event.command);
        const task = ui.task("$ " + title, {
          details: {
            ...(command !== title && { command }),
            ...(cwd !== undefined && { cwd }),
          },
        });
        if (event.phase === "skip") task.skip();
        else tasks.set(id, task);
        return drain();
      }
      const task = tasks.get(id);
      if (!task) {
        ui.notice({ title: event.text });
        return drain();
      }
      task.line(event.text, { stream: event.stream });
      return drain();
    },
    onCommandEnd(id, success) {
      const task = tasks.get(id);
      if (!task) return;
      tasks.delete(id);
      if (success) task.success();
      else task.fail();
    },
  };
}
