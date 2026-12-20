import { AsyncLocalStorage } from "node:async_hooks";
import {
  createExec,
  createWait,
  TerminalLock,
  type Exec,
  type ExecContext,
  type Wait,
  type WaitContext,
} from "@hacksh/runtime";
import type { Logger } from "@hacksh/logging";

/**
 * Invocation-scoped execution context returned by {@link getContext}.
 *
 * Inside a running command (`runCommand`, `runMain`, `runTestCommand`), these match the
 * `logger`, `signal`, `exec`, and `wait` passed to the command handler. Outside a command
 * (such as unit tests or standalone scripts), fallback implementations are provided: a no-op
 * logger, an un-aborted signal, and silent `exec` / `wait` helpers.
 */
export interface HackshContext {
  readonly logger: Logger;
  readonly signal: AbortSignal;
  readonly exec: Exec;
  readonly wait: Wait;
}

interface StoredContext {
  readonly context: HackshContext;
  readonly execContext: ExecContext | undefined;
  readonly waitContext: WaitContext | undefined;
  readonly customExec: boolean;
  readonly customWait: boolean;
}

const CONTEXT_STORE_SYMBOL = Symbol.for("hacksh/context/v1");
const STUB_EXEC_SET_SYMBOL = Symbol.for("hacksh/stub-exec/v1");

function getContextStore(): AsyncLocalStorage<StoredContext> {
  const globalRecord = globalThis as Record<PropertyKey, unknown>;
  const existing = globalRecord[CONTEXT_STORE_SYMBOL];
  if (existing instanceof AsyncLocalStorage) {
    return existing as AsyncLocalStorage<StoredContext>;
  }
  const created = new AsyncLocalStorage<StoredContext>();
  globalRecord[CONTEXT_STORE_SYMBOL] = created;
  return created;
}

function getStubExecSet(): WeakSet<Exec> {
  const globalRecord = globalThis as Record<PropertyKey, unknown>;
  const existing = globalRecord[STUB_EXEC_SET_SYMBOL];
  if (existing instanceof WeakSet) {
    return existing as WeakSet<Exec>;
  }
  const created = new WeakSet<Exec>();
  globalRecord[STUB_EXEC_SET_SYMBOL] = created;
  return created;
}

function noop(): void {}

function silentStep<T>(name: string, run: () => T): Promise<Awaited<T>>;
function silentStep(name: string, properties?: unknown): void;
function silentStep(_name: string, value?: unknown) {
  if (typeof value === "function") return (async () => value())();
}

function createNoopLogger(category: readonly string[] = []): Logger {
  const frozenCategory = Object.freeze([...category]);
  const logger: Logger = {
    category: frozenCategory,
    trace: noop,
    debug: noop,
    info: noop,
    warn: noop,
    error: noop,
    fatal: noop,
    group: () => logger,
    step: silentStep,
    success: noop,
    with: () => logger,
    getChild: (child) => createNoopLogger([...frozenCategory, child]),
  };
  return logger;
}

const fallbackTerminal = new TerminalLock();

function createFallbackExecContext(signal: AbortSignal): ExecContext {
  return {
    env: process.env,
    mode: { interactive: false },
    print: () => undefined,
    terminal: fallbackTerminal,
    signal,
  };
}

function createFallbackWait(signal: AbortSignal): Wait {
  return createWait({
    interactive: false,
    print: () => Promise.resolve(),
    terminal: fallbackTerminal,
    signal,
  });
}

const defaultLogger: Logger = createNoopLogger();
const defaultSignal: AbortSignal = new AbortController().signal;
const defaultWait: Wait = createFallbackWait(defaultSignal);
let defaultExec: Exec | undefined;

const defaultContext: HackshContext = {
  logger: defaultLogger,
  signal: defaultSignal,
  get exec(): Exec {
    defaultExec ??= createExec(createFallbackExecContext(defaultSignal));
    return defaultExec;
  },
  wait: defaultWait,
};

function wrapExecWithSignal(parentExec: Exec, signal: AbortSignal): Exec {
  return ((file, args, options) => {
    const combinedSignal =
      options?.signal === undefined ? signal : AbortSignal.any([signal, options.signal]);
    return parentExec(file, args, { ...options, signal: combinedSignal });
  }) as Exec;
}

function wrapWaitWithSignal(parentWait: Wait, signal: AbortSignal): Wait {
  return async (work, options) => {
    signal.throwIfAborted();
    const result = await parentWait(work, options);
    signal.throwIfAborted();
    return result;
  };
}

/**
 * Return the active {@link HackshContext} for the current async execution.
 *
 * Call this inside functions rather than at module initialization time so it resolves
 * the context active at the call site. Outside a command invocation or {@link withContext},
 * returns fallback implementations (a no-op `logger`, an un-aborted `signal`, and silent
 * `exec` and `wait` helpers).
 *
 * @example
 * ```ts
 * import { getContext } from "hacksh/context";
 *
 * export async function readGitStatus(cwd: string) {
 *   const { logger, signal, exec, wait } = getContext();
 *   logger.debug("Checking repository status", { cwd });
 *   signal.throwIfAborted();
 *   return wait(() => exec("git", ["status", "--short"], { cwd }), {
 *     message: "Scanning workspace",
 *   });
 * }
 * ```
 */
export function getContext(): HackshContext {
  return getContextStore().getStore()?.context ?? defaultContext;
}

/**
 * Run `fn` with selected fields of the active {@link HackshContext} overridden.
 *
 * Omitted fields inherit from the enclosing context. When `patch.signal` is supplied,
 * it is combined with the parent signal via `AbortSignal.any` so parent cancellation
 * (such as Ctrl-C or broken pipe) is preserved, and `exec` / `wait` follow the combined
 * signal unless also overridden in `patch`.
 *
 * Propagation follows async continuations started within `fn` and restores the parent
 * scope when `fn` returns or throws.
 *
 * @example
 * ```ts
 * import { getContext, withContext } from "hacksh/context";
 *
 * // Narrow the logger category for a helper subtree:
 * await withContext({ logger: getContext().logger.getChild("sync") }, async () => {
 *   getContext().logger.info("Synchronizing files");
 * });
 *
 * // Override dependencies in a unit test:
 * await withContext({ exec: fakeExec, logger: testLogger }, async () => {
 *   await readGitStatus("/repo");
 * });
 * ```
 */
export function withContext<T>(patch: Partial<HackshContext>, fn: () => T): T {
  const store = getContextStore();
  const parent = store.getStore();
  const parentContext = parent?.context ?? defaultContext;
  const parentExecContext = parent?.execContext;
  const parentWaitContext = parent?.waitContext;
  const parentCustomExec = parent?.customExec ?? false;
  const parentCustomWait = parent?.customWait ?? false;

  const logger = patch.logger ?? parentContext.logger;
  const hasSignalPatch = patch.signal !== undefined;
  const signal = hasSignalPatch
    ? AbortSignal.any([parentContext.signal, patch.signal!])
    : parentContext.signal;

  const nextExecContext: ExecContext | undefined =
    parentExecContext === undefined
      ? undefined
      : hasSignalPatch
        ? { ...parentExecContext, signal }
        : parentExecContext;

  const nextWaitContext: WaitContext | undefined =
    parentWaitContext === undefined
      ? undefined
      : hasSignalPatch
        ? {
            ...parentWaitContext,
            signal: AbortSignal.any([parentWaitContext.signal, patch.signal!]),
          }
        : parentWaitContext;

  let exec: Exec;
  let customExec: boolean;
  if (patch.exec !== undefined) {
    exec = patch.exec;
    customExec = true;
  } else if (hasSignalPatch) {
    if (isStubExec(parentContext.exec)) {
      exec = parentContext.exec;
      customExec = parentCustomExec;
    } else if (!parentCustomExec) {
      exec = createExec(nextExecContext ?? createFallbackExecContext(signal));
      customExec = false;
    } else {
      exec = wrapExecWithSignal(parentContext.exec, signal);
      customExec = true;
    }
  } else {
    exec = parentContext.exec;
    customExec = parentCustomExec;
  }

  let wait: Wait;
  let customWait: boolean;
  if (patch.wait !== undefined) {
    wait = patch.wait;
    customWait = true;
  } else if (hasSignalPatch) {
    if (!parentCustomWait) {
      wait =
        nextWaitContext !== undefined ? createWait(nextWaitContext) : createFallbackWait(signal);
      customWait = false;
    } else {
      wait = wrapWaitWithSignal(parentContext.wait, signal);
      customWait = true;
    }
  } else {
    wait = parentContext.wait;
    customWait = parentCustomWait;
  }

  const nextContext: HackshContext = {
    logger,
    signal,
    exec,
    wait,
  };

  return store.run(
    {
      context: nextContext,
      execContext: nextExecContext,
      waitContext: nextWaitContext,
      customExec,
      customWait,
    },
    fn,
  );
}

/** Internal: bind a command invocation's public context and private runtime slots. */
export function runWithInvocationContext<T>(
  context: HackshContext,
  internal: { execContext: ExecContext; waitContext: WaitContext; customExec: boolean },
  fn: () => T,
): T {
  return getContextStore().run(
    {
      context,
      execContext: internal.execContext,
      waitContext: internal.waitContext,
      customExec: internal.customExec,
      customWait: false,
    },
    fn,
  );
}

/** Internal: return the active invocation's `ExecContext`, or `undefined` outside a command. */
export function activeExecContext(): ExecContext | undefined {
  return getContextStore().getStore()?.execContext;
}

/** Internal: mark an `Exec` created by `createStubExec` so `withContext({ signal })` does not wrap it. */
export function markStubExec(exec: Exec): void {
  getStubExecSet().add(exec);
}

/** Internal: check whether an `Exec` was created by `createStubExec`. */
export function isStubExec(exec: Exec): boolean {
  return getStubExecSet().has(exec);
}
