import { HackshPipeError } from "./errors.ts";
import type { OutputWriter } from "./printer.ts";

export interface PipeSinkOptions {
  /** Called with each line after it was written successfully. */
  onWritten?: (line: string) => void;
}

/** Writes pipe records straight to stdout, bypassing the printer and the terminal lock. */
export interface PipeSink {
  /** Write one line. Rejects with `HackshPipeError` when the write fails. */
  write(line: string): Promise<void>;
}

/**
 * Create the sink for a pipe command's stdout. A write completes when `stdout.write` returns,
 * and only a synchronous throw counts as a failure.
 */
export function createPipeSink(stdout: OutputWriter, options: PipeSinkOptions = {}): PipeSink {
  return {
    async write(line) {
      try {
        stdout.write(line);
      } catch (error) {
        throw new HackshPipeError("Failed to write a pipe record to standard output", {
          reason: "write-error",
          cause: error,
        });
      }
      options.onWritten?.(line);
    },
  };
}
