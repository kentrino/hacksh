import { createWriteQueue } from "@hacksh/shared";
import { type LogPrinter, type LogPrintEvent } from "@hacksh/logger-contract";

/** A file printer and its logger must submit to the same queue so close sees every pending write. */
export class LogQueue implements LogPrinter {
  readonly #writes;
  #closed = false;
  readonly #finish;
  constructor(write: LogPrinter["print"], finish?: LogPrinter["flush"]) {
    this.#finish = finish;
    this.#writes = createWriteQueue<LogPrintEvent | undefined>((event) =>
      event ? write(event) : finish?.(),
    );
  }

  /** Direct printer users (including the CLI) await the result themselves. */
  async print(event: LogPrintEvent) {
    if (!this.#closed) await this.#writes.enqueue(event, false);
  }

  /** Synchronous logger calls defer output errors to flush. */
  submit(event: LogPrintEvent) {
    if (!this.#closed) void this.#writes.enqueue(event, true);
  }

  flush() {
    if (this.#finish && !this.#closed) void this.#writes.enqueue(undefined, true);
    return this.#writes.drain();
  }

  async stop() {
    this.#closed = true;
    await this.#writes.settled();
  }
}
