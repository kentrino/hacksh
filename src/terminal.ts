export type TerminalOwner = "prompt" | "exec" | "stdin";

export class TerminalLock {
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
