import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vite-plus/test";
import { z } from "zod";
import {
  defineCommand,
  definePipeCommand,
  getContext as getMainContext,
  HackshError,
  pipe,
  runCommand,
  withContext as withMainContext,
  type Exec,
  type HackshContext,
} from "./index.ts";
import { getContext, withContext } from "./context.ts";
import type { PrintEvent, Printer } from "./printer-api.ts";
import { createStubExec, runTestCommand } from "./testing.ts";

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

describe("hacksh/context", () => {
  it("shares the same API between hacksh and hacksh/context", () => {
    expect(getMainContext).toBe(getContext);
    expect(withMainContext).toBe(withContext);
  });

  describe("inside runCommand and runTestCommand", () => {
    it("returns the exact handler logger, signal, exec, and wait without private slots", async () => {
      let fromHandler: HackshContext | undefined;
      let fromGetContext: HackshContext | undefined;
      let keys: string[] = [];

      const cmd = defineCommand({
        name: "demo",
        async run(ctx) {
          fromHandler = {
            logger: ctx.logger,
            signal: ctx.signal,
            exec: ctx.exec,
            wait: ctx.wait,
          };
          fromGetContext = getContext();
          keys = Object.keys(fromGetContext);
        },
      });

      const exitCode = await runCommand(cmd, []);
      expect(exitCode).toBe(0);
      expect(fromGetContext).toBeDefined();
      expect(fromGetContext?.logger).toBe(fromHandler?.logger);
      expect(fromGetContext?.signal).toBe(fromHandler?.signal);
      expect(fromGetContext?.exec).toBe(fromHandler?.exec);
      expect(fromGetContext?.wait).toBe(fromHandler?.wait);
      expect(keys.sort()).toEqual(["exec", "logger", "signal", "wait"]);
    });

    it("provides context inside pipe commands", async () => {
      let sameLogger = false;
      let sameSignal = false;
      let sameExec = false;
      let sameWait = false;

      const cmd = definePipeCommand({
        name: "pipe-demo",
        output: pipe.json(z.object({ ok: z.boolean() })),
        async run(ctx) {
          const current = getContext();
          sameLogger = current.logger === ctx.logger;
          sameSignal = current.signal === ctx.signal;
          sameExec = current.exec === ctx.exec;
          sameWait = current.wait === ctx.wait;
          await ctx.emit({ ok: true });
        },
      });

      const result = await runTestCommand(cmd, []);
      expect(result.exitCode).toBe(0);
      expect(result.records).toEqual([{ ok: true }]);
      expect({ sameLogger, sameSignal, sameExec, sameWait }).toEqual({
        sameLogger: true,
        sameSignal: true,
        sameExec: true,
        sameWait: true,
      });
    });

    it("reflects logLevel and log file destinations for helper logs", async () => {
      const dir = await mkdtemp(path.join(tmpdir(), "hacksh-context-log-"));
      const logFile = path.join(dir, "run.jsonl");
      const events: PrintEvent[] = [];
      const printer: Printer = {
        print(event) {
          events.push(event);
        },
      };

      async function helper() {
        const { logger } = getContext();
        logger.debug("debug message", { step: 1 });
        logger.info("info message", { step: 2 });
      }

      try {
        const cmd = defineCommand({
          name: "log-demo",
          async run() {
            await helper();
          },
        });

        const exitCode = await runCommand(cmd, [], {
          printer,
          logLevel: "info",
          log: { file: logFile, format: "jsonl", level: "debug" },
        });
        expect(exitCode).toBe(0);

        const printedMessages = events
          .filter((e) => e.type === "log")
          .map((e) => e.record.rawMessage);
        expect(printedMessages).toEqual(["info message"]);

        const fileLines = (await readFile(logFile, "utf8"))
          .trim()
          .split("\n")
          .map((line) => JSON.parse(line) as { rawMessage: string });
        expect(fileLines.map((entry) => entry.rawMessage)).toEqual([
          "debug message",
          "info message",
        ]);
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    });

    it("reflects invocation cancellation on signal, exec, and wait", async () => {
      const controller = new AbortController();
      let execReason: string | undefined;
      let waitAborted = false;

      const cmd = defineCommand({
        name: "cancel-demo",
        async run() {
          const { signal, exec, wait } = getContext();
          expect(signal.aborted).toBe(false);
          controller.abort(new Error("stop now"));
          expect(signal.aborted).toBe(true);

          const res = await exec(process.execPath, ["-e", ""], { reject: false });
          if (res.status === "failed") execReason = res.reason;

          try {
            await wait(() => "never", { message: "waiting" });
          } catch (error) {
            waitAborted = error instanceof Error && error.message === "stop now";
          }
        },
      });

      const exitCode = await runCommand(cmd, [], { signal: controller.signal });
      expect(exitCode).toBe(0);
      expect(execReason).toBe("aborted");
      expect(waitAborted).toBe(true);
    });

    it("reflects createStubExec in runTestCommand and keeps options clean under withContext({ signal })", async () => {
      const stub = createStubExec((call) => {
        if (call.command.file === "git") return { stdout: "clean\n" };
        return undefined;
      });

      const childController = new AbortController();
      let stdout = "";
      let abortedReason: string | undefined;

      const cmd = defineCommand({
        name: "stub-demo",
        async run() {
          await withContext({ signal: childController.signal }, async () => {
            const first = await getContext().exec("git", ["status"]);
            stdout = first.stdout;

            childController.abort(new Error("child cancelled"));
            const second = await getContext().exec("git", ["status"], { reject: false });
            if (second.status === "failed") abortedReason = second.reason;
          });
        },
      });

      const result = await runTestCommand(cmd, [], { exec: stub });
      expect(result.exitCode).toBe(0);
      expect(stdout).toBe("clean");
      expect(abortedReason).toBe("aborted");
      expect(stub.calls).toHaveLength(2);
      // Stub was not wrapped, so options were not polluted with an injected signal.
      expect(stub.calls[0]?.options).toBeUndefined();
      expect(stub.calls[1]?.options).toEqual({ reject: false });
    });
  });

  describe("async propagation and concurrent isolation", () => {
    it("inherits context across awaits and isolates concurrent invocations", async () => {
      const seenA: string[][] = [];
      const seenB: string[][] = [];

      const cmdA = defineCommand({
        name: "alpha",
        async run() {
          seenA.push([...getContext().logger.category]);
          await sleep(15);
          seenA.push([...getContext().logger.category]);
        },
      });

      const cmdB = defineCommand({
        name: "beta",
        async run() {
          seenB.push([...getContext().logger.category]);
          await sleep(5);
          seenB.push([...getContext().logger.category]);
        },
      });

      const [resA, resB] = await Promise.all([runTestCommand(cmdA, []), runTestCommand(cmdB, [])]);
      expect(resA.exitCode).toBe(0);
      expect(resB.exitCode).toBe(0);
      expect(seenA).toEqual([["alpha"], ["alpha"]]);
      expect(seenB).toEqual([["beta"], ["beta"]]);
    });
  });

  describe("withContext nesting, partial overrides, and restoration", () => {
    it("overrides only specified fields and restores parent after normal, sync-throw, and rejected outcomes", async () => {
      const categories: (readonly string[])[] = [];

      const cmd = defineCommand({
        name: "nest",
        async run(ctx) {
          const base = getContext();
          categories.push(base.logger.category);

          await withContext({ logger: base.logger.getChild("sub") }, async () => {
            const inner = getContext();
            expect(inner.signal).toBe(base.signal);
            expect(inner.exec).toBe(base.exec);
            expect(inner.wait).toBe(base.wait);
            categories.push(inner.logger.category);
            await sleep(5);
            categories.push(getContext().logger.category);
          });
          expect(getContext().logger).toBe(ctx.logger);

          expect(() =>
            withContext({ logger: base.logger.getChild("sync-err") }, () => {
              categories.push(getContext().logger.category);
              throw new Error("boom");
            }),
          ).toThrow("boom");
          expect(getContext().logger).toBe(ctx.logger);

          await expect(
            withContext({ logger: base.logger.getChild("async-err") }, async () => {
              categories.push(getContext().logger.category);
              await sleep(1);
              throw new Error("async boom");
            }),
          ).rejects.toThrow("async boom");
          expect(getContext().logger).toBe(ctx.logger);
        },
      });

      const result = await runTestCommand(cmd, []);
      expect(result.exitCode).toBe(0);
      expect(categories).toEqual([
        ["nest"],
        ["nest", "sub"],
        ["nest", "sub"],
        ["nest", "sync-err"],
        ["nest", "async-err"],
      ]);
    });

    it("combines parent and child signals and propagates to default exec and wait", async () => {
      const parentController = new AbortController();
      const childController = new AbortController();
      let execAbortedByChild = false;
      let waitAbortedByChild = false;
      let parentStillAbortsChildScope = false;

      const cmd = defineCommand({
        name: "signal-combine",
        async run() {
          // 1. Child abort cancels inner exec and wait while leaving parent intact.
          await withContext({ signal: childController.signal }, async () => {
            childController.abort(new Error("child-stop"));
            expect(getContext().signal.aborted).toBe(true);

            const res = await getContext().exec(process.execPath, ["-e", ""], { reject: false });
            execAbortedByChild = res.status === "failed" && res.reason === "aborted";

            try {
              await getContext().wait(() => "ok", { message: "waiting" });
            } catch (error) {
              waitAbortedByChild = error instanceof Error && error.message === "child-stop";
            }
          });
          expect(getContext().signal.aborted).toBe(false);

          // 2. Parent abort still cancels a nested withContext({ signal }) scope.
          const freshChild = new AbortController();
          await withContext({ signal: freshChild.signal }, async () => {
            parentController.abort(new Error("parent-stop"));
            parentStillAbortsChildScope = getContext().signal.aborted;
          });
        },
      });

      const exitCode = await runCommand(cmd, [], { signal: parentController.signal });
      expect(exitCode).toBe(0);
      expect(execAbortedByChild).toBe(true);
      expect(waitAbortedByChild).toBe(true);
      expect(parentStillAbortsChildScope).toBe(true);
    });

    it("wraps opaque custom exec to forward combined signal", async () => {
      const seenSignals: (AbortSignal | undefined)[] = [];
      const customExec = vi.fn(async (file, args, options) => {
        seenSignals.push(options?.signal);
        return {
          status: "succeeded" as const,
          command: { file, args: [...(args ?? [])], cwd: options?.cwd },
          stdout: "custom",
          stderr: "",
          exitCode: 0 as const,
        };
      }) as unknown as Exec;

      const scopeController = new AbortController();
      const callController = new AbortController();

      await withContext({ exec: customExec }, async () => {
        await withContext({ signal: scopeController.signal }, async () => {
          await getContext().exec("tool", ["a"]);
          await getContext().exec("tool", ["b"], { signal: callController.signal });
        });
      });

      expect(seenSignals).toHaveLength(2);
      expect(seenSignals[0]?.aborted).toBe(false);
      expect(seenSignals[1]?.aborted).toBe(false);

      callController.abort();
      expect(seenSignals[0]?.aborted).toBe(false);
      expect(seenSignals[1]?.aborted).toBe(true);

      scopeController.abort();
      expect(seenSignals[0]?.aborted).toBe(true);
    });

    it("wraps custom wait to enforce signal before and after execution", async () => {
      const preAborted = new AbortController();
      preAborted.abort(new Error("already aborted"));
      const onCall = vi.fn();
      const customWait: HackshContext["wait"] = async (work) => {
        onCall();
        return work();
      };

      await withContext({ wait: customWait }, async () => {
        await withContext({ signal: preAborted.signal }, async () => {
          await expect(getContext().wait(() => "nope", { message: "pre" })).rejects.toThrow(
            "already aborted",
          );
        });
      });
      expect(onCall).not.toHaveBeenCalled();

      const midAbort = new AbortController();
      await withContext({ wait: customWait }, async () => {
        await withContext({ signal: midAbort.signal }, async () => {
          await expect(
            getContext().wait(
              async () => {
                midAbort.abort(new Error("mid-abort"));
                return "done";
              },
              { message: "mid" },
            ),
          ).rejects.toThrow("mid-abort");
        });
      });
      expect(onCall).toHaveBeenCalledTimes(1);
    });
  });

  describe("outside a command (fallback behavior)", () => {
    it("provides a silent no-op logger with working with() and getChild() chains", () => {
      const { logger } = getContext();
      expect(logger.category).toEqual([]);
      logger.trace("t");
      logger.debug("d");
      logger.info("i");
      logger.warn("w");
      logger.error("e");
      logger.fatal(new Error("f"));
      logger.step("s");
      logger.success("ok");

      const child = logger.with({ req: 1 }).getChild("sub").with({ req: 2 });
      expect(child.category).toEqual(["sub"]);
      child.info("still silent");
    });

    it("provides an un-aborted signal and working silent exec", async () => {
      const ctx = getContext();
      expect(ctx.signal.aborted).toBe(false);
      expect(Object.keys(ctx).sort()).toEqual(["exec", "logger", "signal", "wait"]);

      const res = await ctx.exec(process.execPath, ["-e", 'process.stdout.write("hi\\n")']);
      expect(res.status).toBe("succeeded");
      expect(res.stdout).toBe("hi");
    });

    it("provides fallback wait with validation, shared terminal lock, and abort detection", async () => {
      const { wait, exec } = getContext();

      // Validation matches createWait contract.
      await expect(wait(() => "x", { message: "" })).rejects.toThrow(TypeError);
      await expect(wait("not-a-fn" as unknown as () => void, { message: "bad" })).rejects.toThrow(
        TypeError,
      );

      // Concurrent fallback waits share the fallback TerminalLock, matching in-command behavior.
      let releaseFirst!: () => void;
      const firstReady = new Promise<void>((resolve) => {
        releaseFirst = resolve;
      });
      const first = wait(
        async () => {
          await firstReady;
          return "a";
        },
        { message: "first" },
      );
      await expect(wait(() => "b", { message: "second" })).rejects.toThrow(/already active/i);
      releaseFirst();
      expect(await first).toBe("a");

      // Inherited-stdio exec inside fallback wait reports overlapping, matching in-command behavior.
      const nestedResult = await wait(
        () => exec(process.execPath, ["-e", ""], { stdout: "inherit", reject: false }),
        { message: "outer" },
      );
      expect(nestedResult.status).toBe("failed");
      if (nestedResult.status === "failed") {
        expect(nestedResult.reason).toBe("overlapping");
      }

      // Mid-execution abort detection works under withContext({ signal }) outside a command.
      const controller = new AbortController();
      await withContext({ signal: controller.signal }, async () => {
        await expect(
          getContext().wait(
            async () => {
              controller.abort(new Error("fallback-abort"));
              return "finished";
            },
            { message: "aborting" },
          ),
        ).rejects.toThrow("fallback-abort");
      });
    });

    it("keeps createStubExec throwing outside a command even inside withContext", async () => {
      const stub = createStubExec(() => ({ stdout: "ok" }));
      expect(() => stub("git", ["status"])).toThrow(
        "Stub exec must run inside runCommand or runTestCommand",
      );

      const controller = new AbortController();
      withContext({ signal: controller.signal }, () => {
        expect(() => stub("git", ["status"])).toThrow(
          "Stub exec must run inside runCommand or runTestCommand",
        );
      });
    });

    it("propagates fallback exec signal under withContext({ signal }) outside a command", async () => {
      const controller = new AbortController();
      controller.abort();

      await withContext({ signal: controller.signal }, async () => {
        await expect(getContext().exec(process.execPath, ["-e", ""])).rejects.toSatisfy(
          (err: unknown) =>
            err instanceof HackshError &&
            err.detail.kind === "exec" &&
            err.detail.result.reason === "aborted",
        );
      });
    });
  });
});
