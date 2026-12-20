import { PassThrough, Writable } from "node:stream";
import { it, expect } from "vite-plus/test";
import { z } from "zod";
import type { OutputWriter } from "@hacksh/plain-printer";
import { pipe, runPipeCommand, type PipeEnd } from "./index.ts";

const HookResponse = z.object({
  decision: z.enum(["allow", "block"]),
  reason: z.string().optional(),
});
const Package = z.object({ name: z.string(), version: z.string() });

function captureOutput(
  output: PipeEnd,
  stream?: OutputWriter,
  signal = new AbortController().signal,
) {
  const records: unknown[] = [];
  const lines: string[] = [];
  const stdout = stream ?? {
    write(text: string) {
      lines.push(text);
    },
  };
  function run(
    handler: (emit: (value: unknown) => Promise<void>) => void | number | Promise<void | number>,
  ) {
    return runPipeCommand({
      contract: { output },
      stdin: undefined,
      stdout,
      signal,
      brokenPipe: new AbortController(),
      records,
      invoke({ emit }) {
        if (!emit) throw new Error("Expected output");
        return handler(emit);
      },
    });
  }
  return { records, lines, run };
}

it("reports schema issue paths and keeps invalid values off stdout", async () => {
  const { run, records, lines } = captureOutput(pipe.jsonLines(Package));
  await expect(
    run(async (emit) => {
      await emit({ name: "ok", version: "1" });
      await emit({ name: 1 });
    }),
  ).rejects.toMatchObject({
    detail: {
      kind: "pipe",
      reason: "invalid-value",
      issues: [{ path: ["name"] }, { path: ["version"] }],
    },
  });
  expect(records).toEqual([{ name: "ok", version: "1" }]);
  expect(lines).toEqual(['{"name":"ok","version":"1"}\n']);
});

it("rejects non-JSON output before writing", async () => {
  const { run, records, lines } = captureOutput(pipe.json(z.object({ at: z.unknown() })));
  await expect(run((emit) => emit({ at: new Date(0) }))).rejects.toMatchObject({
    message: expect.stringContaining("`at`"),
    detail: { reason: "not-serializable" },
  });
  expect(records).toEqual([]);
  expect(lines).toEqual([]);
});

it("omits undefined object values after parsing", async () => {
  const { run, lines } = captureOutput(pipe.json(HookResponse));
  await run((emit) => emit({ decision: "allow", reason: undefined }));
  expect(lines).toEqual(['{"decision":"allow"}\n']);
});

it("rejects a second json value", async () => {
  const { run, lines, records } = captureOutput(pipe.json(HookResponse));
  await expect(
    run(async (emit) => {
      await emit({ decision: "allow" });
      await emit({ decision: "block" });
    }),
  ).rejects.toMatchObject({ detail: { reason: "duplicate" } });
  expect(records).toEqual([{ decision: "allow" }]);
  expect(lines).toEqual(['{"decision":"allow"}\n']);
});

it("serializes concurrent json emits and retains the first failure", async () => {
  const { run, records } = captureOutput(pipe.json(HookResponse));
  const outcomes: string[] = [];
  await expect(
    run(async (emit) => {
      await Promise.all([
        emit({ decision: "allow" }).then(() => outcomes.push("first")),
        emit({ decision: "block" }).catch((error) => outcomes.push(error.detail.reason)),
      ]);
    }),
  ).rejects.toMatchObject({ detail: { reason: "duplicate" } });
  expect(outcomes).toEqual(["first", "duplicate"]);
  expect(records).toEqual([{ decision: "allow" }]);
});

it("requires a json value on success unless empty is allowed", async () => {
  const missing = captureOutput(pipe.json(HookResponse));
  await expect(missing.run(() => undefined)).rejects.toMatchObject({
    detail: { reason: "missing" },
  });
  expect(missing.records).toEqual([]);
  const empty = captureOutput(pipe.json(HookResponse, { empty: true }));
  await expect(empty.run(() => 0)).resolves.toBe(0);
  expect(empty.records).toEqual([]);
});

it("keeps an explicit nonzero exit code without the json value", async () => {
  await expect(captureOutput(pipe.json(HookResponse)).run(() => 3)).resolves.toBe(3);
});

it("reports validation failures even when the handler catches them", async () => {
  const { run } = captureOutput(pipe.jsonLines(Package));
  await expect(
    run(async (emit) => {
      await emit({ name: 1 }).catch(() => {});
      return 0;
    }),
  ).rejects.toMatchObject({ detail: { reason: "invalid-value" } });
});

it("drains unawaited emits and rejects late emits", async () => {
  const { run, records } = captureOutput(pipe.jsonLines(Package));
  let late: () => Promise<void>;
  await run((emit) => {
    void emit({ name: "a", version: "1" });
    late = () => emit({ name: "b", version: "2" });
  });
  expect(records).toEqual([{ name: "a", version: "1" }]);
  await expect(late!()).rejects.toMatchObject({ detail: { reason: "closed" } });
});

it("excludes failed synchronous writes from records", async () => {
  const cause = new Error("boom");
  let calls = 0;
  const { run, records } = captureOutput(pipe.jsonLines(Package), {
    write() {
      if (++calls === 2) throw cause;
    },
  });
  await expect(
    run(async (emit) => {
      await emit({ name: "a", version: "1" });
      await emit({ name: "b", version: "2" });
    }),
  ).rejects.toMatchObject({ cause, detail: { reason: "write-error" } });
  expect(records).toEqual([{ name: "a", version: "1" }]);
});
it("waits for drain before the next write and keeps at most one write pending", async () => {
  const stream = new PassThrough({ highWaterMark: 1 });
  const write = stream.write.bind(stream) as (chunk: unknown, callback?: () => void) => boolean;
  let needDrain = false;
  let blockedWrites = 0;
  let writesWhileBlocked = 0;
  stream.write = ((chunk: unknown, callback?: () => void) => {
    if (needDrain) writesWhileBlocked += 1;
    const accepted = write(chunk, callback);
    if (!accepted) {
      needDrain = true;
      blockedWrites += 1;
    }
    return accepted;
  }) as typeof stream.write;
  stream.on("drain", () => {
    needDrain = false;
  });
  let text = "";
  stream.on("data", (chunk: Buffer) => {
    text += chunk.toString();
    stream.pause();
    setImmediate(() => stream.resume());
  });
  const packages = Array.from({ length: 20 }, (_, index) => ({
    name: `p${index}`,
    version: "1",
  }));

  const { run, records } = captureOutput(pipe.jsonLines(Package), stream);
  await run(async (emit) => {
    await Promise.all(packages.map((item) => emit(item)));
  });
  expect(blockedWrites).toBeGreaterThan(0);
  expect(writesWhileBlocked).toBe(0);
  expect(records).toEqual(packages);
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect(
    text
      .trimEnd()
      .split("\n")
      .map((line) => JSON.parse(line)),
  ).toEqual(packages);
  expect(stream.listenerCount("error")).toBe(0);
});

it("keeps nonzero handler status on disconnection", async () => {
  for (const output of [pipe.jsonLines(Package), pipe.json(Package)]) {
    const stream = new Writable({
      write(_chunk, _encoding, done) {
        done(Object.assign(new Error("closed"), { code: "EPIPE" }));
      },
    });
    const { run } = captureOutput(output, stream);
    await expect(
      run(async (emit) => {
        await emit({ name: "a", version: "1" }).catch(() => {});
        return 4;
      }),
    ).resolves.toBe(4);
  }
});

it("stops waiting for drain when the invocation signal aborts", async () => {
  const controller = new AbortController();
  const reason = new Error("stop");
  const stream = new PassThrough({ highWaterMark: 1 });

  const { run } = captureOutput(pipe.jsonLines(Package), stream, controller.signal);
  await expect(
    run((emit) => {
      setImmediate(() => controller.abort(reason));
      return emit({ name: "a", version: "1" });
    }),
  ).rejects.toBe(reason);
  expect(stream.listenerCount("drain")).toBe(0);
  expect(stream.listenerCount("close")).toBe(0);
});
