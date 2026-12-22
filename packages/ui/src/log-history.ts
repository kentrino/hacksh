import type { Disclosure, Row } from "./layout.ts";

interface Scope {
  id: string;
  name: string;
}
export interface Branch extends Scope {
  parent?: Branch;
  started?: number;
  progress?: string;
  end?: { success: boolean; durationMs: number; skipped?: boolean };
  failedChild?: boolean;
  collapsed: boolean;
}

/** Owned by the running printer, across Ink unmounts and prompt sessions. */
export class LogHistory {
  timeline = false;
  verbose = false;
  expanded: ReadonlySet<Disclosure> = new Set();
  offsets = { tree: 0, timeline: 0 };
  /** Recent visible event headings for prompts and waits. */
  readonly promptContext: string[] = [];
  lines: Row[] = [];
  allLines: Row[] = [];
  branches = new Map<string, Branch>();
  running = 0;
  // Index once as entries arrive. Spinner ticks only visit the visible tail.
  children = new Map<Branch | undefined, { index: number; verbose: boolean }[]>();

  add(parent: Branch | undefined, index: number, verbose = false) {
    const list = this.children.get(parent) ?? [];
    list.push({ index, verbose });
    this.children.set(parent, list);
  }

  append(row: Row, hidden = false) {
    this.allLines.push(row);
    if (!hidden) this.lines.push(row);
  }

  register(scope: Scope, parent?: Branch) {
    let branch = this.branches.get(scope.id);
    if (!branch) {
      branch = { ...scope, parent, collapsed: false };
      this.branches.set(scope.id, branch);
    }
    return branch;
  }

  finish(branch: Branch, end: { success: boolean; durationMs: number; skipped?: boolean }) {
    if (branch.started !== undefined) this.running--;
    branch.progress = undefined;
    branch.end = end;
    branch.collapsed = (end.success || !!end.skipped) && !branch.failedChild;
    if (!end.success && !end.skipped) {
      for (let node = branch.parent; node; node = node.parent) {
        node.failedChild = true;
        node.collapsed = false;
      }
    }
  }
}
