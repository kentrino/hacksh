export type TerminalOwner = "prompt" | "exec" | "stdin";

export class TerminalLock {
  mouseReports?: MouseReports;
  onChange?: () => void;
  #owner: TerminalOwner | undefined;

  get owner(): TerminalOwner | undefined {
    return this.#owner;
  }

  acquire(owner: TerminalOwner): boolean {
    if (this.#owner !== undefined) return false;
    this.#owner = owner;
    this.onChange?.();
    return true;
  }

  release(): void {
    this.#owner = undefined;
    this.onChange?.();
  }
}

/** Describe the current terminal owner for a request that could not acquire the terminal. */
export function terminalInUseMessage(owner: TerminalOwner | undefined): string {
  if (owner === "exec") return "A command is using the terminal";
  if (owner === "stdin") return "Standard input is being read";
  return "Another prompt is already active";
}

// A report can start while Ink owns stdin and finish during a prompt.
// Latin-1 maps bytes one-to-one so split UTF-8 keys survive the round trip.
export class MouseReports {
  #pending = "";
  #dashboardBytes = 0;

  observe = (chunk: Uint8Array | string): void => {
    this.#pending = this.#prefix(this.#pending + Buffer.from(chunk).toString("latin1"));
    this.#dashboardBytes = this.#pending.length;
  };

  #prefix(data: string): string {
    const start = data.lastIndexOf("\x1b");
    if (start < 0 || data.length - start > 32) return "";
    return /^(?:\[(?:<(?:\d+;){0,2}\d*)?)?$/u.test(data.slice(start + 1)) ? data.slice(start) : "";
  }

  get pending(): boolean {
    return this.#pending.length > 0;
  }

  keys(chunk: Uint8Array | string): Buffer {
    const data = this.#pending + Buffer.from(chunk).toString("latin1");
    this.#pending = this.#prefix(data);
    const complete = data.slice(0, data.length - this.#pending.length);
    if (!complete) return Buffer.alloc(0);
    const parts = complete.split("\x1b");
    let keys = parts[0]!;
    for (const part of parts.slice(1)) {
      const report = /^\[<\d+;\d+;\d+[Mm]/u.exec(part);
      // Unmatched dashboard bytes belong to Ink, not the prompt.
      keys += report ? part.slice(report[0].length) : ("\x1b" + part).slice(this.#dashboardBytes);
      this.#dashboardBytes = 0;
    }
    return Buffer.from(keys, "latin1");
  }

  flush(): string {
    const keys = this.#pending.slice(this.#dashboardBytes);
    this.#pending = "";
    this.#dashboardBytes = 0;
    return keys;
  }
}
