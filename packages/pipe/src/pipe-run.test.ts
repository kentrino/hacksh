import { Writable } from "node:stream";
import { it, expect } from "vite-plus/test";
import { z } from "zod";
import { pipe, runPipeCommand } from "./index.ts";

it("drains concurrent emits in order and records only successfully written values", async () => {
  const records: unknown[] = [];
  const lines: string[] = [];
  await expect(
    runPipeCommand({
      contract: { output: pipe.jsonLines(z.number()) },
      stdin: undefined,
      stdout: {
        write(line) {
          lines.push(line);
        },
      },
      records,
      signal: new AbortController().signal,
      brokenPipe: new AbortController(),
      async invoke({ emit }) {
        await Promise.allSettled([emit!(1), emit!(2), emit!("invalid")]);
      },
    }),
  ).rejects.toMatchObject({ detail: { kind: "pipe", reason: "invalid-value" } });
  expect(lines).toEqual(["1\n", "2\n"]);
  expect(records).toEqual([1, 2]);
});

it("stops JSON Lines on EPIPE without recording the failed write or aborting the invocation", async () => {
  const records: unknown[] = [];
  const brokenPipe = new AbortController();
  const signal = new AbortController().signal;
  const stdout = new Writable({
    write(_chunk, _encoding, done) {
      setImmediate(() => done(Object.assign(new Error("closed"), { code: "EPIPE" })));
    },
  });
  await expect(
    runPipeCommand({
      contract: { output: pipe.jsonLines(z.string()) },
      stdin: undefined,
      stdout,
      records,
      signal,
      brokenPipe,
      invoke: ({ emit }) => emit!("lost"),
    }),
  ).resolves.toBe(0);
  expect(brokenPipe.signal.aborted).toBe(true);
  expect(signal.aborted).toBe(false);
  expect(records).toEqual([]);
});
