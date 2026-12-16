import type { Branch, LogHistory } from "./log-history.ts";
interface LogDetails {
  parent?: Branch;
  branch?: Branch;
  readonly fields?: Readonly<Record<string, unknown>>;
  readonly details?: readonly string[];
}
interface Message extends LogDetails {
  readonly type: "message";
  readonly completed?: boolean;
  readonly title: string;
}
interface Verbose extends LogDetails {
  readonly type: "verbose";
  readonly text: string;
}
interface Wait {
  readonly type: "wait";
  readonly id: object;
  readonly message: string;
  readonly frame: number;
  readonly status: "active" | "done" | "failed";
}
interface Command {
  readonly type: "command";
  readonly id: object;
  readonly name: string;
  readonly invocation: string;
  readonly status?: "running" | "done" | "failed";
  readonly details?: readonly string[];
}
interface Prompt {
  readonly confirm?: boolean;
  readonly context?: readonly string[];
  readonly title: string;
  readonly input?: string;
  readonly placeholder?: string;
  readonly editing?: boolean;
  readonly choices?: readonly {
    label: string;
    selected: boolean;
    focused?: boolean;
    hint?: string;
    details?: readonly string[];
  }[];
  readonly detailsOpen?: boolean;
  readonly multiselect?: boolean;
  readonly help: string;
  readonly error?: string;
}
export type RunAction =
  | Wait
  | Message
  | Command
  | { readonly type: "command-end"; readonly id: object; readonly status: "done" | "failed" }
  | { readonly type: "line"; readonly id?: object; readonly text: string }
  | Verbose
  | { readonly type: "output"; readonly text: string }
  | { readonly type: "prompt"; readonly prompt: Prompt | undefined };

export interface VerboseRange {
  readonly position: number;
  readonly start: number;
  readonly end: number;
}

export interface RunStore {
  readonly entries: readonly (
    | Message
    | Wait
    | Command
    | { readonly type: "line"; readonly text: string }
  )[];
  readonly history: ReadonlyMap<object, readonly string[]>;
  readonly verbose: readonly Verbose[];
  readonly verboseRanges: readonly VerboseRange[];
  readonly outputs: readonly string[];
  readonly prompt?: Prompt;
}

// Reduce a whole frame at once so a burst of child output copies each history only once.
export function reduceRun(
  previous: RunStore | undefined,
  actions: readonly RunAction[],
  tree?: LogHistory,
): RunStore {
  const entries = [...(previous?.entries ?? [])];
  const history = new Map(previous?.history);
  const verbose = [...(previous?.verbose ?? [])];
  const verboseRanges = [...(previous?.verboseRanges ?? [])];
  const outputs = [...(previous?.outputs ?? [])];
  const changed = new Map<object, string[]>();
  let prompt = previous?.prompt;
  function append(entry: RunStore["entries"][number]) {
    tree?.add(entry.type === "message" ? entry.parent : undefined, entries.length);
    entries.push(entry);
  }
  for (const action of actions) {
    switch (action.type) {
      case "prompt":
        prompt = action.prompt;
        break;
      case "verbose": {
        const index = verbose.length;
        tree?.add(action.parent, index, true);
        verbose.push(action);
        const position = entries.length;
        const last = verboseRanges.at(-1);
        if (last && last.position === position) {
          verboseRanges[verboseRanges.length - 1] = {
            position,
            start: last.start,
            end: index + 1,
          };
        } else {
          verboseRanges.push({ position, start: index, end: index + 1 });
        }
        break;
      }
      case "output":
        outputs.push(action.text);
        break;
      case "message":
        append(action);
        break;
      case "wait": {
        const index = entries.findLastIndex(
          (entry) => entry.type === "wait" && entry.id === action.id,
        );
        if (index === -1) append(action);
        else entries[index] = action;
        break;
      }
      case "command":
        append(action);
        history.set(action.id, []);
        break;
      case "command-end": {
        const index = entries.findLastIndex(
          (entry) => entry.type === "command" && entry.id === action.id,
        );
        const entry = entries[index];
        if (entry?.type === "command") entries[index] = { ...entry, status: action.status };
        break;
      }
      case "line": {
        const { id, text } = action;
        if (!id || !history.has(id)) {
          append({ type: "line", text });
          break;
        }
        let lines = changed.get(id);
        if (!lines) {
          lines = history.get(id)!.slice(-5);
          changed.set(id, lines);
          history.set(id, lines);
        }
        lines.push(text);
        break;
      }
    }
  }
  // The printer owns complete failure diagnostics. The view shows only five recent lines.
  for (const [id, lines] of changed) history.set(id, lines.slice(-5));
  return { entries, history, verbose, verboseRanges, outputs, prompt };
}
