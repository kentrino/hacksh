import { describe, expect, expectTypeOf, it } from "vite-plus/test";
import { z } from "zod";
import type { $brand } from "zod/v4/core";
import {
  checkPipe,
  defineCommand,
  defineCommandWith,
  definePipeCommand,
  definePipeCommandWith,
  HackshError,
  pipe,
  runCommand,
  type CommandDef,
  type NamedCommandDef,
  type RootCommandDef,
} from "./index.ts";
import type { TerminalOutput } from "@hacksh/plain-printer";
import { runTestCommand } from "./testing.ts";

const Package = z.object({ name: z.string(), version: z.string() });
const Name = z.object({ name: z.string() });

const packages = definePipeCommand({ output: pipe.jsonLines(Package), run() {} });
const onePackage = definePipeCommand({ output: pipe.json(Package), run() {} });
const readPackages = definePipeCommand({ input: pipe.jsonLines(Package), run() {} });
const readNames = definePipeCommand({ input: pipe.jsonLines(Name), run() {} });
const readOnePackage = definePipeCommand({ input: pipe.json(Package), run() {} });
const plain = defineCommand({ name: "plain", run() {} });

type Mismatch<Reason extends string> = { error: Reason };

function capturedStdout(): TerminalOutput & { text(): string } {
  const chunks: string[] = [];
  return {
    isTTY: false,
    write(chunk: string) {
      chunks.push(chunk);
    },
    text() {
      return chunks.join("");
    },
  };
}

/** Run `upstream` and pipe its captured stdout into `downstream`'s stdin. */
async function runPiped(
  upstream: Parameters<typeof runTestCommand>[0],
  downstream: Parameters<typeof runTestCommand>[0],
) {
  const stdout = capturedStdout();
  const up = await runTestCommand(upstream, [], { stdout });
  if (up.exitCode !== 0) return { up, down: undefined, wire: stdout.text() };
  const down = await runTestCommand(downstream, [], { stdin: stdout.text() });
  return { up, down, wire: stdout.text() };
}

describe("checkPipe", () => {
  it("does nothing at runtime", () => {
    const before = Object.getOwnPropertySymbols(packages);
    expectTypeOf(checkPipe(packages, readPackages)).toEqualTypeOf<void>();
    expect(checkPipe(packages, readPackages)).toBeUndefined();
    expect(Object.getOwnPropertySymbols(packages)).toEqual(before);
  });

  it("accepts every framing pair except jsonLines into json", () => {
    checkPipe(onePackage, readOnePackage);
    checkPipe(packages, readPackages);
    checkPipe(onePackage, readPackages);
    // @ts-expect-error many records cannot feed a single JSON value
    checkPipe(packages, readOnePackage);
  });

  it("rejects a missing required key", () => {
    const names = definePipeCommand({ output: pipe.jsonLines(Name), run() {} });
    // @ts-expect-error `version` is missing
    checkPipe(names, readPackages);
  });

  it("rejects a different value type", () => {
    const numbered = definePipeCommand({
      output: pipe.jsonLines(z.object({ name: z.number() })),
      run() {},
    });
    // @ts-expect-error `name` is a number upstream and a string downstream
    checkPipe(numbered, readNames);
  });

  it("rejects an optional upstream key that is required downstream", () => {
    const partial = definePipeCommand({
      output: pipe.jsonLines(z.object({ name: z.string().optional() })),
      run() {},
    });
    // @ts-expect-error `name` may be absent
    checkPipe(partial, readNames);
  });

  it("rejects commands without the needed end", () => {
    // @ts-expect-error the upstream declares no output
    checkPipe(readNames, readNames);
    // @ts-expect-error the downstream declares no input
    checkPipe(packages, packages);
  });

  it("rejects commands made by defineCommand", () => {
    // @ts-expect-error the upstream is not a pipe command
    checkPipe(plain, readNames);
    // @ts-expect-error the downstream is not a pipe command
    checkPipe(packages, plain);
    const widened: CommandDef = packages;
    // @ts-expect-error a widened pipe command no longer carries its ends
    checkPipe(widened, readNames);
  });

  it("puts a readable reason in the error type", () => {
    const check = checkPipe<typeof packages, typeof readOnePackage>;
    expectTypeOf(check)
      .parameter(1)
      .toMatchTypeOf<Mismatch<"upstream jsonLines output cannot feed a downstream json input">>();
    expectTypeOf(checkPipe<typeof readNames, typeof readNames>)
      .parameter(1)
      .toMatchTypeOf<Mismatch<"upstream command declares no output">>();
    expectTypeOf(checkPipe<typeof packages, typeof packages>)
      .parameter(1)
      .toMatchTypeOf<Mismatch<"downstream command declares no input">>();
    expectTypeOf(checkPipe<typeof plain, typeof readNames>)
      .parameter(1)
      .toMatchTypeOf<Mismatch<"upstream is not a pipe command">>();
    expectTypeOf(checkPipe<typeof packages, typeof plain>)
      .parameter(1)
      .toMatchTypeOf<Mismatch<"downstream is not a pipe command">>();
    const numbers = definePipeCommand({ input: pipe.json(z.number()), run() {} });
    expectTypeOf(checkPipe<typeof onePackage, typeof numbers>)
      .parameter(1)
      .toMatchTypeOf<Mismatch<"upstream output is not assignable to downstream input">>();
  });

  it("rejects a union when one of its members does not fit", () => {
    const upstream = [packages, plain][0]!;
    // @ts-expect-error the upstream may be `plain`
    checkPipe(upstream, readNames);
    const downstream = [readNames, readOnePackage][0]!;
    // @ts-expect-error the downstream may read a single JSON value
    checkPipe(packages, downstream);
  });

  it("accepts extra upstream keys", () => {
    checkPipe(packages, readNames);
  });

  it("accepts missing default and optional downstream keys", () => {
    const withDefault = definePipeCommand({
      input: pipe.jsonLines(Package.extend({ tag: z.string().default("latest") })),
      run() {},
    });
    const withOptional = definePipeCommand({
      input: pipe.jsonLines(Package.extend({ tag: z.string().optional() })),
      run() {},
    });
    checkPipe(packages, withDefault);
    checkPipe(packages, withOptional);
  });

  it("follows TypeScript in rejecting objects that share no key with an all-optional input", () => {
    const tags = definePipeCommand({
      input: pipe.jsonLines(z.object({ tag: z.string().optional() })),
      run() {},
    });
    // @ts-expect-error TypeScript's weak type detection
    checkPipe(packages, tags);
  });

  it("accepts the same union or lazy schema on both ends", () => {
    const Event = z.union([
      z.object({ type: z.literal("added"), name: z.string() }),
      z.object({ type: z.literal("removed"), id: z.number() }),
    ]);
    const events = definePipeCommand({
      input: pipe.jsonLines(Event),
      output: pipe.jsonLines(Event),
      run() {},
    });
    checkPipe(events, events);

    type Tree = { name: string; children: Tree[] };
    const Tree: z.ZodType<Tree, Tree> = z.lazy(() =>
      z.object({ name: z.string(), children: z.array(Tree) }),
    );
    const trees = definePipeCommand({
      input: pipe.json(Tree),
      output: pipe.json(Tree),
      run() {},
    });
    checkPipe(trees, trees);
    checkPipe(trees, readNames);
    // @ts-expect-error a tree has no `version`
    checkPipe(trees, readPackages);
  });

  it("compares the upstream schema's output with the downstream schema's input", () => {
    const Count = z.string().transform(Number);
    const counts = definePipeCommand({
      input: pipe.json(Count),
      output: pipe.json(Count),
      run() {},
    });
    const numbers = definePipeCommand({ input: pipe.json(z.number()), run() {} });
    checkPipe(counts, numbers);
    // @ts-expect-error the transform writes a number but reads a string
    checkPipe(counts, counts);
  });

  it("leaves value constraints, strict objects, coercion, and empty output to runtime", () => {
    const constrained = definePipeCommand({
      input: pipe.jsonLines(z.object({ name: z.string().min(3) })),
      run() {},
    });
    const strict = definePipeCommand({
      input: pipe.jsonLines(z.strictObject(Name.shape)),
      run() {},
    });
    const coerced = definePipeCommand({
      input: pipe.jsonLines(z.object({ name: z.coerce.number() })),
      run() {},
    });
    const silent = definePipeCommand({ output: pipe.json(Package, { empty: true }), run() {} });
    checkPipe(packages, constrained);
    checkPipe(packages, strict);
    checkPipe(packages, coerced);
    checkPipe(silent, readOnePackage);
  });

  it("keeps the ends with invocation data and rootArgs", async () => {
    const RootArgs = z.object({ verbose: z.boolean().optional() });
    const define = definePipeCommandWith<{ token: string }>();
    const list = define({ name: "list", output: pipe.jsonLines(Package), run() {} });
    const publish = define({
      rootArgs: RootArgs,
      input: pipe.jsonLines(Package),
      output: pipe.json(Name),
      run() {},
    });
    checkPipe(list, publish);
    checkPipe(publish, readNames);
    // @ts-expect-error `version` is missing
    checkPipe(publish, readPackages);
    // @ts-expect-error the upstream declares no output
    checkPipe(readNames, publish);

    const cli = defineCommandWith<{ token: string }>()({
      name: "tool",
      args: RootArgs,
      subCommands: { list, publish },
    });
    expect(await runCommand(cli, ["list"], { data: { token: "t" } })).toBe(0);
  });

  it("returns commands that still fit command types, runCommand, and subCommands", async () => {
    const list = definePipeCommand({ name: "list", output: pipe.jsonLines(Package), run() {} });
    const named: NamedCommandDef = list;
    const root: RootCommandDef = list;
    const cli = defineCommand({ name: "tool", subCommands: { list: named, root } });
    expect(await runCommand(list, [])).toBe(0);
    expect(await runCommand(cli, ["list"])).toBe(0);
  });

  it("rejects Date -> Date and bigint -> bigint at compile time and runtime", async () => {
    const emitDate = definePipeCommand({
      name: "emit-date",
      output: pipe.json(z.date()),
      async run({ emit }) {
        await emit(new Date(0));
      },
    });
    const readDate = definePipeCommand({
      name: "read-date",
      input: pipe.json(z.date()),
      run() {},
    });
    // @ts-expect-error Date cannot be serialized as strict JSON
    checkPipe(emitDate, readDate);
    expectTypeOf(checkPipe<typeof emitDate, typeof readDate>)
      .parameter(1)
      .toMatchTypeOf<Mismatch<"upstream output cannot be serialized as strict JSON">>();

    const dateRun = await runPiped(emitDate, readDate);
    expect(dateRun.up.exitCode).toBe(1);
    expect(dateRun.up.error).toBeInstanceOf(HackshError);
    expect(dateRun.up.error?.detail).toMatchObject({ kind: "pipe", reason: "not-serializable" });
    expect(dateRun.wire).toBe("");

    const emitBigInt = definePipeCommand({
      name: "emit-bigint",
      output: pipe.json(z.bigint()),
      async run({ emit }) {
        await emit(42n);
      },
    });
    const readBigInt = definePipeCommand({
      name: "read-bigint",
      input: pipe.json(z.bigint()),
      run() {},
    });
    // @ts-expect-error bigint cannot be serialized as strict JSON
    checkPipe(emitBigInt, readBigInt);
    expectTypeOf(checkPipe<typeof emitBigInt, typeof readBigInt>)
      .parameter(1)
      .toMatchTypeOf<Mismatch<"upstream output cannot be serialized as strict JSON">>();

    const bigIntRun = await runPiped(emitBigInt, readBigInt);
    expect(bigIntRun.up.exitCode).toBe(1);
    expect(bigIntRun.up.error).toBeInstanceOf(HackshError);
    expect(bigIntRun.up.error?.detail).toMatchObject({ kind: "pipe", reason: "not-serializable" });
    expect(bigIntRun.wire).toBe("");
  });

  it("accepts explicit ISO string transforms and plain JSON records at compile time and runtime", async () => {
    const IsoDate = z.date().transform((value) => value.toISOString());
    const emitIso = definePipeCommand({
      name: "emit-iso",
      output: pipe.json(IsoDate),
      async run({ emit }) {
        await emit(new Date(0));
      },
    });
    const receivedIso: string[] = [];
    const readIso = definePipeCommand({
      name: "read-iso",
      input: pipe.json(z.string()),
      run({ input }) {
        receivedIso.push(input);
      },
    });
    checkPipe(emitIso, readIso);

    const isoRun = await runPiped(emitIso, readIso);
    expect(isoRun.up.exitCode).toBe(0);
    expect(isoRun.down?.exitCode).toBe(0);
    expect(isoRun.wire).toBe('"1970-01-01T00:00:00.000Z"\n');
    expect(receivedIso).toEqual(["1970-01-01T00:00:00.000Z"]);

    const PlainRecord = z.object({
      name: z.string(),
      count: z.number(),
      active: z.boolean(),
      note: z.string().nullable(),
      tag: z.string().optional(),
      nested: z.object({ items: z.array(z.string()), scores: z.record(z.string(), z.number()) }),
    });
    const emitRecord = definePipeCommand({
      name: "emit-record",
      output: pipe.json(PlainRecord),
      async run({ emit }) {
        await emit({
          name: "hacksh",
          count: 3,
          active: true,
          note: null,
          tag: undefined,
          nested: { items: ["a", "b"], scores: { x: 1 } },
        });
      },
    });
    const receivedRecords: z.output<typeof PlainRecord>[] = [];
    const readRecord = definePipeCommand({
      name: "read-record",
      input: pipe.json(PlainRecord),
      run({ input }) {
        receivedRecords.push(input);
      },
    });
    checkPipe(emitRecord, readRecord);

    const recordRun = await runPiped(emitRecord, readRecord);
    expect(recordRun.up.exitCode).toBe(0);
    expect(recordRun.down?.exitCode).toBe(0);
    expect(recordRun.wire).toBe(
      '{"name":"hacksh","count":3,"active":true,"note":null,"nested":{"items":["a","b"],"scores":{"x":1}}}\n',
    );
    expect(receivedRecords).toEqual([
      {
        name: "hacksh",
        count: 3,
        active: true,
        note: null,
        nested: { items: ["a", "b"], scores: { x: 1 } },
      },
    ]);

    const emitEmpty = definePipeCommand({ output: pipe.json(z.object({})), run() {} });
    const readEmpty = definePipeCommand({ input: pipe.json(z.object({})), run() {} });
    checkPipe(emitEmpty, readEmpty);

    const emitJson = definePipeCommand({ output: pipe.json(z.json()), run() {} });
    const readJson = definePipeCommand({ input: pipe.json(z.json()), run() {} });
    checkPipe(emitJson, readJson);
  });

  it("accepts Zod branded primitives, objects, arrays, and nested branded values", async () => {
    const UserId = z.string().brand<"UserId">();
    const User = z.object({ id: UserId, name: z.string() }).brand<"User">();
    const Ids = z.array(UserId).brand<"Ids">();
    const Envelope = z.object({ user: User, ids: Ids });

    const emitUser = definePipeCommand({
      name: "emit-user",
      output: pipe.json(User),
      async run({ emit }) {
        await emit({ id: "u1", name: "Ada" });
      },
    });
    const receivedUsers: z.output<typeof User>[] = [];
    const readUser = definePipeCommand({
      name: "read-user",
      input: pipe.json(User),
      run({ input }) {
        receivedUsers.push(input);
      },
    });
    checkPipe(emitUser, readUser);
    const userRun = await runPiped(emitUser, readUser);
    expect(userRun.up.exitCode).toBe(0);
    expect(userRun.down?.exitCode).toBe(0);
    expect(receivedUsers).toEqual([{ id: "u1", name: "Ada" }]);

    const emitIds = definePipeCommand({
      name: "emit-ids",
      output: pipe.json(Ids),
      async run({ emit }) {
        await emit(["u1", "u2"]);
      },
    });
    const receivedIds: z.output<typeof Ids>[] = [];
    const readIds = definePipeCommand({
      name: "read-ids",
      input: pipe.json(Ids),
      run({ input }) {
        receivedIds.push(input);
      },
    });
    checkPipe(emitIds, readIds);
    const idsRun = await runPiped(emitIds, readIds);
    expect(idsRun.up.exitCode).toBe(0);
    expect(idsRun.down?.exitCode).toBe(0);
    expect(receivedIds).toEqual([["u1", "u2"]]);

    const emitEnvelope = definePipeCommand({ output: pipe.json(Envelope), run() {} });
    const readEnvelope = definePipeCommand({ input: pipe.json(Envelope), run() {} });
    checkPipe(emitEnvelope, readEnvelope);
  });

  it("rejects branded open types, branded unsendable schemas, and real $brand properties", async () => {
    const BrandedBadObject = z.object({ at: z.date() }).brand<"Event">();
    const emitBadBrandedObject = definePipeCommand({
      output: pipe.json(BrandedBadObject),
      run() {},
    });
    const readBadBrandedObject = definePipeCommand({
      input: pipe.json(BrandedBadObject),
      run() {},
    });
    // @ts-expect-error branded object still fails when a property is Date
    checkPipe(emitBadBrandedObject, readBadBrandedObject);
    expectTypeOf(checkPipe<typeof emitBadBrandedObject, typeof readBadBrandedObject>)
      .parameter(1)
      .toMatchTypeOf<Mismatch<"upstream output cannot be serialized as strict JSON">>();

    const BrandedBadArray = z.array(z.date()).brand<"Dates">();
    const emitBadBrandedArray = definePipeCommand({
      output: pipe.json(BrandedBadArray),
      run() {},
    });
    const readBadBrandedArray = definePipeCommand({
      input: pipe.json(BrandedBadArray),
      run() {},
    });
    // @ts-expect-error branded array still fails when elements are Date
    checkPipe(emitBadBrandedArray, readBadBrandedArray);
    expectTypeOf(checkPipe<typeof emitBadBrandedArray, typeof readBadBrandedArray>)
      .parameter(1)
      .toMatchTypeOf<Mismatch<"upstream output cannot be serialized as strict JSON">>();

    const BrandedUnknown = z.unknown().brand<"AnyPayload">();
    const emitBrandedUnknown = definePipeCommand({
      name: "emit-branded-unknown",
      output: pipe.json(BrandedUnknown),
      async run({ emit }) {
        await emit(new Date(0));
      },
    });
    const readBrandedUnknown = definePipeCommand({
      name: "read-branded-unknown",
      input: pipe.json(BrandedUnknown),
      run() {},
    });
    // @ts-expect-error branding unknown does not make it provably strict JSON
    checkPipe(emitBrandedUnknown, readBrandedUnknown);
    expectTypeOf(checkPipe<typeof emitBrandedUnknown, typeof readBrandedUnknown>)
      .parameter(1)
      .toMatchTypeOf<Mismatch<"upstream output cannot be serialized as strict JSON">>();
    expect((await runPiped(emitBrandedUnknown, readBrandedUnknown)).up.error?.detail).toMatchObject(
      {
        kind: "pipe",
        reason: "not-serializable",
      },
    );

    const BrandedObject = z.custom<object>((value) => typeof value === "object").brand<"Obj">();
    const emitBrandedObject = definePipeCommand({ output: pipe.json(BrandedObject), run() {} });
    const readBrandedObject = definePipeCommand({ input: pipe.json(BrandedObject), run() {} });
    // @ts-expect-error branding bare object does not make it provably strict JSON
    checkPipe(emitBrandedObject, readBrandedObject);
    expectTypeOf(checkPipe<typeof emitBrandedObject, typeof readBrandedObject>)
      .parameter(1)
      .toMatchTypeOf<Mismatch<"upstream output cannot be serialized as strict JSON">>();

    const BrandedVoid = z.void().brand<"Void">();
    const emitBrandedVoid = definePipeCommand({ output: pipe.json(BrandedVoid), run() {} });
    const readBrandedVoid = definePipeCommand({ input: pipe.json(BrandedVoid), run() {} });
    // @ts-expect-error branding void does not make it provably strict JSON
    checkPipe(emitBrandedVoid, readBrandedVoid);
    expectTypeOf(checkPipe<typeof emitBrandedVoid, typeof readBrandedVoid>)
      .parameter(1)
      .toMatchTypeOf<Mismatch<"upstream output cannot be serialized as strict JSON">>();

    const NestedBrandedUnknown = z.object({ x: BrandedUnknown });
    const emitNestedBrandedUnknown = definePipeCommand({
      output: pipe.json(NestedBrandedUnknown),
      run() {},
    });
    const readNestedBrandedUnknown = definePipeCommand({
      input: pipe.json(NestedBrandedUnknown),
      run() {},
    });
    // @ts-expect-error nested branded unknown is still rejected
    checkPipe(emitNestedBrandedUnknown, readNestedBrandedUnknown);
    expectTypeOf(checkPipe<typeof emitNestedBrandedUnknown, typeof readNestedBrandedUnknown>)
      .parameter(1)
      .toMatchTypeOf<Mismatch<"upstream output cannot be serialized as strict JSON">>();

    const ArrayBrandedUnknown = z.array(BrandedUnknown);
    const emitArrayBrandedUnknown = definePipeCommand({
      output: pipe.json(ArrayBrandedUnknown),
      run() {},
    });
    const readArrayBrandedUnknown = definePipeCommand({
      input: pipe.json(ArrayBrandedUnknown),
      run() {},
    });
    // @ts-expect-error array of branded unknown is still rejected
    checkPipe(emitArrayBrandedUnknown, readArrayBrandedUnknown);
    expectTypeOf(checkPipe<typeof emitArrayBrandedUnknown, typeof readArrayBrandedUnknown>)
      .parameter(1)
      .toMatchTypeOf<Mismatch<"upstream output cannot be serialized as strict JSON">>();

    const RealBrandProp = z.custom<{ [$brand]: Date }>(() => true);
    const emitRealBrandProp = definePipeCommand({ output: pipe.json(RealBrandProp), run() {} });
    const readRealBrandProp = definePipeCommand({ input: pipe.json(RealBrandProp), run() {} });
    // @ts-expect-error a non-brand $brand property is still rejected as a symbol key
    checkPipe(emitRealBrandProp, readRealBrandProp);
    expectTypeOf(checkPipe<typeof emitRealBrandProp, typeof readRealBrandProp>)
      .parameter(1)
      .toMatchTypeOf<Mismatch<"upstream output cannot be serialized as strict JSON">>();
  });

  it("rejects nested unsendable types in objects, arrays, tuples, and records", async () => {
    const emitNestedDate = definePipeCommand({
      name: "emit-nested-date",
      output: pipe.json(z.object({ meta: z.object({ at: z.date() }) })),
      async run({ emit }) {
        await emit({ meta: { at: new Date(0) } });
      },
    });
    const readNestedDate = definePipeCommand({
      name: "read-nested-date",
      input: pipe.json(z.object({ meta: z.object({ at: z.date() }) })),
      run() {},
    });
    // @ts-expect-error nested Date is not strict JSON
    checkPipe(emitNestedDate, readNestedDate);
    expect((await runPiped(emitNestedDate, readNestedDate)).up.error?.detail).toMatchObject({
      kind: "pipe",
      reason: "not-serializable",
    });

    const emitOptionalDate = definePipeCommand({
      output: pipe.json(z.object({ at: z.date().optional() })),
      run() {},
    });
    const readOptionalDate = definePipeCommand({
      input: pipe.json(z.object({ at: z.date().optional() })),
      run() {},
    });
    // @ts-expect-error optional Date property is still unsendable when present
    checkPipe(emitOptionalDate, readOptionalDate);

    const emitBigIntArray = definePipeCommand({
      name: "emit-bigint-array",
      output: pipe.json(z.object({ ids: z.array(z.bigint()) })),
      async run({ emit }) {
        await emit({ ids: [1n, 2n] });
      },
    });
    const readBigIntArray = definePipeCommand({
      name: "read-bigint-array",
      input: pipe.json(z.object({ ids: z.array(z.bigint()) })),
      run() {},
    });
    // @ts-expect-error bigint inside array is not strict JSON
    checkPipe(emitBigIntArray, readBigIntArray);
    expect((await runPiped(emitBigIntArray, readBigIntArray)).up.error?.detail).toMatchObject({
      kind: "pipe",
      reason: "not-serializable",
    });

    const emitTupleDate = definePipeCommand({
      output: pipe.json(z.tuple([z.string(), z.date()])),
      run() {},
    });
    const readTupleDate = definePipeCommand({
      input: pipe.json(z.tuple([z.string(), z.date()])),
      run() {},
    });
    // @ts-expect-error Date inside tuple is not strict JSON
    checkPipe(emitTupleDate, readTupleDate);

    const emitRecordDate = definePipeCommand({
      output: pipe.json(z.record(z.string(), z.date())),
      run() {},
    });
    const readRecordDate = definePipeCommand({
      input: pipe.json(z.record(z.string(), z.date())),
      run() {},
    });
    // @ts-expect-error Date inside Record value is not strict JSON
    checkPipe(emitRecordDate, readRecordDate);
  });

  it("rejects unions containing unsendable members without collapsing them to never", async () => {
    const StringOrDate = z.union([z.string(), z.date()]);
    const emitUnionDate = definePipeCommand({
      name: "emit-union-date",
      output: pipe.json(StringOrDate),
      async run({ emit }) {
        await emit(new Date(0));
      },
    });
    const readUnionDate = definePipeCommand({
      name: "read-union-date",
      input: pipe.json(StringOrDate),
      run() {},
    });
    const readString = definePipeCommand({ input: pipe.json(z.string()), run() {} });
    // @ts-expect-error union member Date is not strict JSON
    checkPipe(emitUnionDate, readUnionDate);
    // @ts-expect-error union member Date must not collapse to never
    checkPipe(emitUnionDate, readString);
    expect((await runPiped(emitUnionDate, readUnionDate)).up.error?.detail).toMatchObject({
      kind: "pipe",
      reason: "not-serializable",
    });

    const EventWithBadBranch = z.union([
      z.object({ kind: z.literal("ok"), value: z.string() }),
      z.object({ kind: z.literal("bad"), count: z.bigint() }),
    ]);
    const emitBadBranch = definePipeCommand({
      output: pipe.jsonLines(EventWithBadBranch),
      run() {},
    });
    const readBadBranch = definePipeCommand({
      input: pipe.jsonLines(EventWithBadBranch),
      run() {},
    });
    // @ts-expect-error one union branch contains bigint
    checkPipe(emitBadBranch, readBadBranch);

    const emitUnionArray = definePipeCommand({
      output: pipe.json(z.array(z.union([z.string(), z.bigint()]))),
      run() {},
    });
    const readUnionArray = definePipeCommand({
      input: pipe.json(z.array(z.union([z.string(), z.bigint()]))),
      run() {},
    });
    // @ts-expect-error array element union contains bigint
    checkPipe(emitUnionArray, readUnionArray);

    const emitString = definePipeCommand({
      name: "emit-string",
      output: pipe.json(z.string()),
      async run({ emit }) {
        await emit("ok");
      },
    });
    const receivedUnion: (string | Date)[] = [];
    const readStringOrDate = definePipeCommand({
      name: "read-string-or-date",
      input: pipe.json(StringOrDate),
      run({ input }) {
        receivedUnion.push(input);
      },
    });
    checkPipe(emitString, readStringOrDate);
    const stringToUnionRun = await runPiped(emitString, readStringOrDate);
    expect(stringToUnionRun.up.exitCode).toBe(0);
    expect(stringToUnionRun.down?.exitCode).toBe(0);
    expect(receivedUnion).toEqual(["ok"]);
  });

  it("rejects other strict-json unsendable types and keeps jsonLines -> json framing errors", async () => {
    const emitUndefined = definePipeCommand({
      name: "emit-undefined",
      output: pipe.json(z.undefined()),
      async run({ emit }) {
        await emit(undefined);
      },
    });
    const readUndefined = definePipeCommand({
      name: "read-undefined",
      input: pipe.json(z.undefined()),
      run() {},
    });
    // @ts-expect-error top-level undefined is not strict JSON
    checkPipe(emitUndefined, readUndefined);
    expectTypeOf(checkPipe<typeof emitUndefined, typeof readUndefined>)
      .parameter(1)
      .toMatchTypeOf<Mismatch<"upstream output cannot be serialized as strict JSON">>();
    expect((await runPiped(emitUndefined, readUndefined)).up.error?.detail).toMatchObject({
      kind: "pipe",
      reason: "not-serializable",
    });

    const emitOptionalTop = definePipeCommand({
      output: pipe.json(z.string().optional()),
      run() {},
    });
    const readOptionalTop = definePipeCommand({
      input: pipe.json(z.string().optional()),
      run() {},
    });
    // @ts-expect-error top-level string | undefined is not strict JSON
    checkPipe(emitOptionalTop, readOptionalTop);

    const emitArrayUndefined = definePipeCommand({
      name: "emit-array-undefined",
      output: pipe.json(z.array(z.string().optional())),
      async run({ emit }) {
        await emit(["a", undefined]);
      },
    });
    const readArrayUndefined = definePipeCommand({
      name: "read-array-undefined",
      input: pipe.json(z.array(z.string().optional())),
      run() {},
    });
    // @ts-expect-error undefined inside array is not strict JSON
    checkPipe(emitArrayUndefined, readArrayUndefined);
    expectTypeOf(checkPipe<typeof emitArrayUndefined, typeof readArrayUndefined>)
      .parameter(1)
      .toMatchTypeOf<Mismatch<"upstream output cannot be serialized as strict JSON">>();
    expect((await runPiped(emitArrayUndefined, readArrayUndefined)).up.error?.detail).toMatchObject(
      {
        kind: "pipe",
        reason: "not-serializable",
      },
    );

    const emitSymbol = definePipeCommand({
      name: "emit-symbol",
      output: pipe.json(z.symbol()),
      async run({ emit }) {
        await emit(Symbol("s"));
      },
    });
    const readSymbol = definePipeCommand({
      name: "read-symbol",
      input: pipe.json(z.symbol()),
      run() {},
    });
    // @ts-expect-error symbol is not strict JSON
    checkPipe(emitSymbol, readSymbol);
    expect((await runPiped(emitSymbol, readSymbol)).up.error?.detail).toMatchObject({
      kind: "pipe",
      reason: "not-serializable",
    });

    const FnSchema = z.custom<() => void>((value) => typeof value === "function");
    const emitFn = definePipeCommand({ output: pipe.json(FnSchema), run() {} });
    const readFn = definePipeCommand({ input: pipe.json(FnSchema), run() {} });
    // @ts-expect-error function is not strict JSON
    checkPipe(emitFn, readFn);

    const emitMap = definePipeCommand({
      name: "emit-map",
      output: pipe.json(z.map(z.string(), z.number())),
      async run({ emit }) {
        await emit(new Map([["a", 1]]));
      },
    });
    const readMap = definePipeCommand({
      name: "read-map",
      input: pipe.json(z.map(z.string(), z.number())),
      run() {},
    });
    // @ts-expect-error Map is not strict JSON
    checkPipe(emitMap, readMap);
    expect((await runPiped(emitMap, readMap)).up.error?.detail).toMatchObject({
      kind: "pipe",
      reason: "not-serializable",
    });

    const emitSet = definePipeCommand({
      name: "emit-set",
      output: pipe.json(z.set(z.string())),
      async run({ emit }) {
        await emit(new Set(["a"]));
      },
    });
    const readSet = definePipeCommand({
      name: "read-set",
      input: pipe.json(z.set(z.string())),
      run() {},
    });
    // @ts-expect-error Set is not strict JSON
    checkPipe(emitSet, readSet);
    expect((await runPiped(emitSet, readSet)).up.error?.detail).toMatchObject({
      kind: "pipe",
      reason: "not-serializable",
    });

    const RegExpSchema = z.instanceof(RegExp);
    const emitRegExp = definePipeCommand({
      name: "emit-regexp",
      output: pipe.json(RegExpSchema),
      async run({ emit }) {
        await emit(/abc/);
      },
    });
    const readRegExp = definePipeCommand({
      name: "read-regexp",
      input: pipe.json(RegExpSchema),
      run() {},
    });
    // @ts-expect-error RegExp is not strict JSON
    checkPipe(emitRegExp, readRegExp);
    expect((await runPiped(emitRegExp, readRegExp)).up.error?.detail).toMatchObject({
      kind: "pipe",
      reason: "not-serializable",
    });

    const ToJsonSchema = z.object({ toJSON: z.string() });
    const emitToJson = definePipeCommand({
      name: "emit-tojson",
      output: pipe.json(ToJsonSchema),
      async run({ emit }) {
        await emit({ toJSON: "nope" });
      },
    });
    const readToJson = definePipeCommand({
      name: "read-tojson",
      input: pipe.json(ToJsonSchema),
      run() {},
    });
    // @ts-expect-error objects with a toJSON key are rejected by strict-json
    checkPipe(emitToJson, readToJson);
    expect((await runPiped(emitToJson, readToJson)).up.error?.detail).toMatchObject({
      kind: "pipe",
      reason: "not-serializable",
    });

    const symKey = Symbol("k");
    const SymbolKeySchema = z.custom<{ [symKey]: number }>(
      (value) => typeof value === "object" && value !== null && symKey in value,
    );
    const emitSymbolKey = definePipeCommand({ output: pipe.json(SymbolKeySchema), run() {} });
    const readSymbolKey = definePipeCommand({ input: pipe.json(SymbolKeySchema), run() {} });
    // @ts-expect-error objects with non-brand symbol keys are rejected by strict-json
    checkPipe(emitSymbolKey, readSymbolKey);
    expectTypeOf(checkPipe<typeof emitSymbolKey, typeof readSymbolKey>)
      .parameter(1)
      .toMatchTypeOf<Mismatch<"upstream output cannot be serialized as strict JSON">>();

    const emitUnknown = definePipeCommand({ output: pipe.json(z.unknown()), run() {} });
    const readUnknown = definePipeCommand({ input: pipe.json(z.unknown()), run() {} });
    // @ts-expect-error unknown is not guaranteed to be strict JSON
    checkPipe(emitUnknown, readUnknown);

    const emitAny = definePipeCommand({ output: pipe.json(z.any()), run() {} });
    const readAny = definePipeCommand({ input: pipe.json(z.any()), run() {} });
    // @ts-expect-error any is not guaranteed to be strict JSON
    checkPipe(emitAny, readAny);
    expectTypeOf(checkPipe<typeof emitAny, typeof readAny>)
      .parameter(1)
      .toMatchTypeOf<Mismatch<"upstream output cannot be serialized as strict JSON">>();

    const emitLoose = definePipeCommand({
      output: pipe.json(z.looseObject({ name: z.string() })),
      run() {},
    });
    const readLoose = definePipeCommand({
      input: pipe.json(z.looseObject({ name: z.string() })),
      run() {},
    });
    // @ts-expect-error looseObject allows unknown extra keys that may not be strict JSON
    checkPipe(emitLoose, readLoose);
    expectTypeOf(checkPipe<typeof emitLoose, typeof readLoose>)
      .parameter(1)
      .toMatchTypeOf<Mismatch<"upstream output cannot be serialized as strict JSON">>();

    const emitLinesIso = definePipeCommand({
      output: pipe.jsonLines(z.date().transform((value) => value.toISOString())),
      run() {},
    });
    const readOneString = definePipeCommand({ input: pipe.json(z.string()), run() {} });
    // @ts-expect-error jsonLines cannot feed json even when the wire type is valid
    checkPipe(emitLinesIso, readOneString);
    expectTypeOf(checkPipe<typeof emitLinesIso, typeof readOneString>)
      .parameter(1)
      .toMatchTypeOf<Mismatch<"upstream jsonLines output cannot feed a downstream json input">>();
  });

  it("leaves runtime-only strict-json failures like NaN and Infinity to runtime", async () => {
    const emitNonFinite = definePipeCommand({
      name: "emit-non-finite",
      output: pipe.json(z.number().transform(() => Number.POSITIVE_INFINITY)),
      async run({ emit }) {
        await emit(1);
      },
    });
    const readNumber = definePipeCommand({
      name: "read-number",
      input: pipe.json(z.number()),
      run() {},
    });
    checkPipe(emitNonFinite, readNumber);
    const result = await runPiped(emitNonFinite, readNumber);
    expect(result.up.exitCode).toBe(1);
    expect(result.up.error).toBeInstanceOf(HackshError);
    expect(result.up.error?.detail).toMatchObject({ kind: "pipe", reason: "not-serializable" });
  });
});
