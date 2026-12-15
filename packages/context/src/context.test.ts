import { describe, expect, it, vi } from "vite-plus/test";
import { HackshError } from "@hacksh/errors";
import type { Exec } from "@hacksh/runtime";
import { getContext, withContext, type HackshContext } from "./index.ts";

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

describe("context", () => {
  describe("withContext nesting, partial overrides, and restoration", () => {
    it("overrides only specified fields and restores parent after normal, sync-throw, and rejected outcomes", async () => {
      const categories: (readonly string[])[] = [];

      const logger = getContext().logger.getChild("nest");
      await withContext({ logger }, async () => {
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
        expect(getContext().logger).toBe(logger);

        expect(() =>
          withContext({ logger: base.logger.getChild("sync-err") }, () => {
            categories.push(getContext().logger.category);
            throw new Error("boom");
          }),
        ).toThrow("boom");
        expect(getContext().logger).toBe(logger);

        await expect(
          withContext({ logger: base.logger.getChild("async-err") }, async () => {
            categories.push(getContext().logger.category);
            await sleep(1);
            throw new Error("async boom");
          }),
        ).rejects.toThrow("async boom");
        expect(getContext().logger).toBe(logger);
      });
      expect(categories).toEqual([
        ["nest"],
        ["nest", "sub"],
        ["nest", "sub"],
        ["nest", "sync-err"],
        ["nest", "async-err"],
      ]);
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
