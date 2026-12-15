import { describe, expect, it, vi } from "vite-plus/test";
import { TerminalLock } from "@hacksh/runtime";
import { defineCommand } from "./command.ts";
import { HackshError } from "./errors.ts";
import { withPreparedOutput, type PreparedOutput } from "./terminal-output.ts";

function stubPreparedOutput(overrides: Partial<PreparedOutput> = {}) {
  const sequence: string[] = [];
  const drain = vi.fn(async () => {
    sequence.push("drain");
  });
  const finish = vi.fn(async (success: boolean) => {
    sequence.push(`finish:${success}`);
  });
  const output: PreparedOutput = {
    printer: { print: () => undefined },
    printChecked: async () => undefined,
    drain,
    finish,
    interactive: false,
    input: process.stdin,
    stdout: process.stdout,
    terminal: new TerminalLock(),
    onCommandEnd: () => undefined,
    setCategory: () => undefined,
    ...overrides,
  };
  return { output, sequence, drain, finish };
}

describe("withPreparedOutput", () => {
  const root = defineCommand({ name: "demo", run: () => 0 });

  it("reports preparation failure to the fallback printer once without calling drain or finish", async () => {
    const events: unknown[] = [];
    const fallbackPrinter = { print: vi.fn((event) => void events.push(event)) };
    const onPrepareError = vi.fn(async (error: unknown, fallback) => {
      await fallback.print({
        type: "error",
        error: {
          name: "HackshError",
          message: error instanceof Error ? error.message : String(error),
        },
      });
      return 2;
    });
    const run = vi.fn(async () => 0);

    await expect(
      withPreparedOutput(
        root,
        { env: { DEMO_LOG_LEVEL: "invalid" }, printer: fallbackPrinter },
        { onPrepareError },
        run,
      ),
    ).resolves.toBe(2);

    expect(run).not.toHaveBeenCalled();
    expect(onPrepareError).toHaveBeenCalledOnce();
    expect(onPrepareError.mock.calls[0]?.[0]).toBeInstanceOf(HackshError);
    expect(onPrepareError.mock.calls[0]?.[1]).toBe(fallbackPrinter);
    expect(fallbackPrinter.print).toHaveBeenCalledOnce();
    expect(events).toHaveLength(1);
  });

  it("rethrows preparation failure when onPrepareError is not provided", async () => {
    const run = vi.fn(async () => 0);
    await expect(
      withPreparedOutput(root, { env: { DEMO_LOG_LEVEL: "invalid" } }, {}, run),
    ).rejects.toBeInstanceOf(HackshError);
    expect(run).not.toHaveBeenCalled();
  });

  it("calls drain then finish(true) once each on normal success", async () => {
    const { output, sequence, drain, finish } = stubPreparedOutput();

    await expect(
      withPreparedOutput(
        root,
        { env: {} },
        { prepare: () => output, isSuccess: (code) => code === 0 },
        async () => {
          sequence.push("run");
          return 0;
        },
      ),
    ).resolves.toBe(0);

    expect(sequence).toEqual(["run", "drain", "finish:true"]);
    expect(drain).toHaveBeenCalledOnce();
    expect(finish).toHaveBeenCalledExactlyOnceWith(true);
  });

  it("calls drain then finish(false) once each on non-zero exit", async () => {
    const { output, sequence, drain, finish } = stubPreparedOutput();

    await expect(
      withPreparedOutput(
        root,
        { env: {} },
        { prepare: () => output, isSuccess: (code) => code === 0 },
        async () => {
          sequence.push("run");
          return 1;
        },
      ),
    ).resolves.toBe(1);

    expect(sequence).toEqual(["run", "drain", "finish:false"]);
    expect(drain).toHaveBeenCalledOnce();
    expect(finish).toHaveBeenCalledExactlyOnceWith(false);
  });

  it("calls drain then finish(false) once each when run throws", async () => {
    const { output, sequence, drain, finish } = stubPreparedOutput();
    const boom = new Error("boom");

    await expect(
      withPreparedOutput(
        root,
        { env: {} },
        { prepare: () => output, isSuccess: () => true },
        async () => {
          sequence.push("run");
          throw boom;
        },
      ),
    ).rejects.toBe(boom);

    expect(sequence).toEqual(["run", "drain", "finish:false"]);
    expect(drain).toHaveBeenCalledOnce();
    expect(finish).toHaveBeenCalledExactlyOnceWith(false);
  });

  it("calls finish(false) once when drain throws after a successful run", async () => {
    const drainFailure = new Error("drain failed");
    const sequence: string[] = [];
    const drain = vi.fn(async () => {
      sequence.push("drain");
      throw drainFailure;
    });
    const finish = vi.fn(async (success: boolean) => {
      sequence.push(`finish:${success}`);
    });
    const { output } = stubPreparedOutput({ drain, finish });

    await expect(
      withPreparedOutput(
        root,
        { env: {} },
        { prepare: () => output, isSuccess: () => true },
        async () => {
          sequence.push("run");
          return 0;
        },
      ),
    ).rejects.toBe(drainFailure);

    expect(sequence).toEqual(["run", "drain", "finish:false"]);
    expect(drain).toHaveBeenCalledOnce();
    expect(finish).toHaveBeenCalledExactlyOnceWith(false);
  });

  it("calls drain then finish(false) once each when the signal is aborted", async () => {
    const { output, sequence, drain, finish } = stubPreparedOutput();
    const controller = new AbortController();

    await expect(
      withPreparedOutput(
        root,
        { env: {} },
        { prepare: () => output, signal: controller.signal, isSuccess: () => true },
        async () => {
          sequence.push("run");
          controller.abort(new Error("cancelled"));
          return 0;
        },
      ),
    ).resolves.toBe(0);

    expect(sequence).toEqual(["run", "drain", "finish:false"]);
    expect(drain).toHaveBeenCalledOnce();
    expect(finish).toHaveBeenCalledExactlyOnceWith(false);
  });

  it("applies per-invocation env and prefix without sharing state across runs", async () => {
    const eventsA: string[] = [];
    const eventsB: string[] = [];

    await withPreparedOutput(
      root,
      {
        env: { DEMO_LOG_LEVEL: "debug" },
        printer: {
          print: (event) => {
            if (event.type === "log") eventsA.push(event.record.message);
          },
        },
      },
      {},
      async (output) => {
        await output.printer.print({
          type: "log",
          record: {
            level: "debug",
            kind: "message",
            category: ["demo"],
            message: "visible-in-a",
            rawMessage: "visible-in-a",
            properties: {},
            timestamp: 0,
          },
        });
      },
    );

    await withPreparedOutput(
      root,
      {
        env: { DEMO_LOG_LEVEL: "error" },
        printer: {
          print: (event) => {
            if (event.type === "log") eventsB.push(event.record.message);
          },
        },
      },
      {},
      async (output) => {
        await output.printer.print({
          type: "log",
          record: {
            level: "debug",
            kind: "message",
            category: ["demo"],
            message: "filtered-in-b",
            rawMessage: "filtered-in-b",
            properties: {},
            timestamp: 0,
          },
        });
      },
    );

    expect(eventsA).toEqual(["visible-in-a"]);
    expect(eventsB).toEqual([]);
  });
});
