import type { Disclosure } from "./layout.ts";

interface Scope {
  id: string;
  name: string;
}
export interface Branch extends Scope {
  parent?: Branch;
  started?: number;
  end?: { success: boolean; durationMs: number };
  failedChild?: boolean;
  collapsed: boolean;
}

/** Owned by the running printer, across Ink unmounts and prompt sessions. */
export class LogHistory {
  timeline = false;
  verbose = false;
  expanded: ReadonlySet<Disclosure> = new Set();
  offsets = { tree: 0, timeline: 0 };
  lines: string[] = [];
  allLines: string[] = [];
  branches = new Map<string, Branch>();
  running = 0;
  // Index once as entries arrive. Spinner ticks only visit the visible tail.
  children = new Map<Branch | undefined, { index: number; verbose: boolean }[]>();

  add(parent: Branch | undefined, index: number, verbose = false) {
    const list = this.children.get(parent) ?? [];
    list.push({ index, verbose });
    this.children.set(parent, list);
  }

  append(lines: readonly string[], hidden = false) {
    for (const line of lines) {
      this.allLines.push(line);
      if (!hidden) this.lines.push(line);
    }
  }

  register(scope: Scope, parent?: Branch) {
    let branch = this.branches.get(scope.id);
    if (!branch) {
      branch = { ...scope, parent, collapsed: false };
      this.branches.set(scope.id, branch);
    }
    return branch;
  }

  finish(branch: Branch, end: { success: boolean; durationMs: number }) {
    if (branch.started !== undefined) this.running--;
    branch.end = end;
    branch.collapsed = end.success && !branch.failedChild;
    if (!end.success) {
      for (let node = branch.parent; node; node = node.parent) {
        node.failedChild = true;
        node.collapsed = false;
      }
    }
  }
}
