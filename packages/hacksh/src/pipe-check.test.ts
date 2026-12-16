import { describe, expect, expectTypeOf, it } from "vite-plus/test";
import { z } from "zod";
import {
  checkPipe,
  defineCommand,
  defineCommandWith,
  definePipeCommand,
  definePipeCommandWith,
  pipe,
  runCommand,
  type CommandDef,
  type NamedCommandDef,
  type RootCommandDef,
} from "./index.ts";

const Package = z.object({ name: z.string(), version: z.string() });
const Name = z.object({ name: z.string() });

const packages = definePipeCommand({ output: pipe.jsonLines(Package), run() {} });
const onePackage = definePipeCommand({ output: pipe.json(Package), run() {} });
const readPackages = definePipeCommand({ input: pipe.jsonLines(Package), run() {} });
const readNames = definePipeCommand({ input: pipe.jsonLines(Name), run() {} });
const readOnePackage = definePipeCommand({ input: pipe.json(Package), run() {} });
const plain = defineCommand({ name: "plain", run() {} });

type Mismatch<Reason extends string> = { error: Reason };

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
});
