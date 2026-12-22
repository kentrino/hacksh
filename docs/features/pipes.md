# Pipe commands

A command that reads JSON from stdin or writes JSON to stdout declares that contract with
`definePipeCommand`, so a pipe such as `list-packages | only-public | publish` stays typed and
protected. `definePipeCommand` and `definePipeCommandWith<Data>()` take the same options as
`defineCommand` and `defineCommandWith<Data>()`, plus `input` and `output` descriptors. Omit an
end the command does not use.

- `pipe.json(schema, { empty?: boolean })` is one JSON value.
- `pipe.jsonLines(schema)` is one compact JSON value per line.

The result is an ordinary command. It fits in `subCommands` and works with `runCommand`, `runMain`,
and `runTestCommand`. A parent's pipe contract is not inherited by its children.

The `run` context drops `output`, `stdin`, `prompt`, and `showUsage`, so nothing else writes to
stdout or reads stdin. The other members stay. The context gains `input` when the command declares
one and `emit` when it declares an output. `run` still returns only an exit code.

| Declaration         | `input`                                               | `emit(value)`                  |
| ------------------- | ----------------------------------------------------- | ------------------------------ |
| omitted             | absent; stdin is never read                           | absent                         |
| `pipe.json(S)`      | the validated `z.output<S>`, read before `run` starts | validates and writes one value |
| `pipe.jsonLines(S)` | `AsyncIterable<z.output<S>>`, validated line by line  | validates and writes one line  |

`emit` returns a promise: await it so a slow reader applies backpressure. It validates the value
with the schema, then serializes it strictly. Finite numbers, strings, booleans, `null`, dense
arrays, and plain objects are allowed, and object keys whose value is `undefined` are omitted.
`bigint`, `Date`, non-finite numbers, getters, `toJSON`, and cycles are rejected. A rejected value
is never written. A command that declares `pipe.json` output must `emit` exactly once before it
exits with 0, or at most once when it sets `empty: true`. A non-zero exit may emit nothing.

```ts
import { z } from "zod";
import { definePipeCommand, pipe, runMain } from "hacksh";

const guard = definePipeCommand({
  name: "guard",
  input: pipe.json(HookInput),
  output: pipe.json(HookResponse, { empty: true }),
  args: z.object({ strict: z.boolean().optional() }),
  async run({ input, emit, args, logger }) {
    const verdict = evaluatePolicy(input, args.strict);
    if (verdict.allow) return 0; // empty: true allows a silent success
    logger.warn(verdict.reason); // stderr
    await emit({ decision: "block", reason: verdict.reason });
    return 2;
  },
});

await runMain(guard, {
  exitCodes: { usage: 1, stdin: 2, pipe: 2, error: 1, unexpected: 2 },
});
```

A command that only produces, filters, or consumes records uses `pipe.jsonLines` on one or both
ends.

```ts
const listPackages = definePipeCommand({
  name: "list-packages",
  output: pipe.jsonLines(PackageSchema),
  async run({ emit, logger, signal }) {
    for await (const pkg of scanPackages({ signal })) {
      logger.info(`found ${pkg.name}`); // stderr
      await emit(pkg);
    }
  },
});

const onlyPublic = definePipeCommand({
  name: "only-public",
  input: pipe.jsonLines(PackageSchema),
  output: pipe.jsonLines(PublicPackageSchema),
  async run({ input, emit }) {
    for await (const pkg of input) {
      if (!pkg.private) await emit({ name: pkg.name, version: pkg.version });
    }
  },
});

const publish = definePipeCommand({
  name: "publish",
  input: pipe.jsonLines(PublicPackageSchema),
  async run({ input, exec, logger }) {
    let count = 0;
    for await (const pkg of input) {
      await exec("npm", ["publish", pkg.name], { stdout: "print" });
      count += 1;
    }
    logger.info(`published ${count} packages`);
  },
});
```

A command that declares an output cannot run `exec(..., { stdout: "inherit" })`: the child would
write into the same stdout, so the call fails with reason
`overlapping` (a `HackshError` with `detail.kind === "exec"` unless `reject` is `false`). Use `stdout: "print"` to show a child's output on stderr, or the default `"pipe"` to
capture it. `stderr: "inherit"` is allowed.

When the downstream reader closes the pipe (`EPIPE`), later `emit` calls reject, and the run stops
without an error report. A `pipe.jsonLines` command that was cut short exits with 0. A `pipe.json`
command that had not yet written its value fails with a `HackshError` (`detail.kind === "pipe"`,
`reason: "disconnected"`), even if `run` caught the rejection and returned 0. An explicit non-zero exit code
is kept.

## Check a pipe before running it

`checkPipe(upstream, downstream)` is a compile-time check that the output of one command fits the
input of the next. It compares the types of the declared ends, so a pair that does not fit fails
type checking. It returns nothing and does nothing at runtime.

```ts
import { checkPipe, defineCommand } from "hacksh";

const cli = defineCommand({
  name: "agent-tools",
  subCommands: { guard, "list-packages": listPackages, "only-public": onlyPublic, publish },
});

checkPipe(listPackages, onlyPublic);
checkPipe(onlyPublic, publish);

// @ts-expect-error `publish` declares no output
checkPipe(publish, onlyPublic);
```

A pair fits when the framing matches (`json` can feed `json` or `jsonLines`, and `jsonLines` can
feed only `jsonLines`), the upstream schema's `z.output` type is provably serializable as strict
JSON, and that `z.output` type is assignable to the downstream schema's `z.input` type. These are
type errors:

- a required downstream key that the upstream lacks or declares as optional
- a key or value of a different type
- an upstream output type that cannot be proven serializable as strict JSON (`Date`, `bigint`,
  `symbol`, `function`, top-level or array-element `undefined`, `Map`, `Set`, `RegExp`, objects
  with `toJSON` or non-brand symbol keys, `any`, `unknown`, `z.looseObject(...)`, or a union or
  nested field containing any of them)
- `jsonLines` output into `json` input
- an upstream without `output`, or a downstream without `input`
- a command made by `defineCommand`, or a pipe command widened to `CommandDef`

Convert non-JSON values explicitly on the upstream schema or narrow open payloads to `z.json()`
before piping:

```ts
// Before: z.date() -> z.date() (rejected by checkPipe and strict JSON serialization)
// After:  transform Date to an ISO string upstream and accept string downstream
const emitAt = definePipeCommand({
  output: pipe.json(z.date().transform((value) => value.toISOString())),
  async run({ emit }) {
    await emit(new Date());
  },
});
const readAt = definePipeCommand({ input: pipe.json(z.string()), run() {} });
checkPipe(emitAt, readAt);
```

Extra upstream keys, Zod `.brand()` schemas, and missing downstream keys that are `optional` or
have a `default` are accepted. As everywhere in TypeScript, an object that shares no key with a
type whose keys are all optional is not assignable to it.

The check sees only types. These mismatches appear when the pipe runs, where `input` and `emit`
still validate every value:

- value constraints such as `.min()` and `.refine()`
- extra keys sent to a `z.strictObject`
- input of `z.coerce` schemas, which is typed as `unknown`
- a `pipe.json(S, { empty: true })` output that sends nothing
- runtime-only strict-JSON failures such as `NaN`, `Infinity`, circular references, sparse arrays,
  getters, class instances structurally identical to plain objects, and structures nested deeper
  than 16 levels
