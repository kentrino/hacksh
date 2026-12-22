# Shared execution context

Deep helper functions and workspace packages can read the running command's `logger`, `signal`,
`exec`, and `wait` without threading `CommandContext` through every call signature. Import
`getContext`, `withContext`, and `type HackshContext` from `hacksh/context` (or `hacksh`):

```ts
import { getContext, withContext } from "hacksh/context";

export async function inspectRepo(cwd: string) {
  const { logger, signal, exec, wait } = getContext();
  logger.debug("Inspecting repository", { cwd });
  signal.throwIfAborted();
  return wait(() => exec("git", ["status", "--short"], { cwd }), {
    message: "Scanning workspace",
  });
}

// Narrow the logger or attach a scoped timeout for a subtree of async work:
await withContext(
  {
    logger: getContext().logger.getChild("sync"),
    signal: AbortSignal.timeout(5_000),
  },
  () => inspectRepo("./repo"),
);
```

- Call `getContext()` inside functions rather than at module load time so it resolves the active
  invocation context.
- `withContext(patch, fn)` overrides only the fields given in `patch` and inherits the rest from
  the enclosing scope across `await` boundaries. When `patch.signal` is set, it is combined with
  the parent signal via `AbortSignal.any` so Ctrl-C or broken-pipe cancellation is preserved, and
  `exec` and `wait` follow the combined signal unless also overridden.
- Outside `runCommand`, `runMain`, `runTestCommand`, and `withContext` (such as unit tests or
  standalone scripts), `getContext()` returns fallback implementations: a silent no-op `logger`
  (including `.with()` and `.getChild()` chains), an un-aborted `signal`, and silent `exec` and
  `wait` helpers.
- In unit tests, use `withContext` to inject a test `exec`, `logger`, `wait`, or `signal` into
  helpers directly, or test full commands with `runTestCommand` and `createStubExec`:

```ts
import { withContext } from "hacksh/context";

await withContext({ exec: fakeExec, logger: testLogger }, async () => {
  await inspectRepo("/tmp/demo");
});
```
