import {
  HackshError,
  type NonInteractiveReason,
  type PromptErrorDetails,
  type PromptErrorReason,
  type PromptKind,
} from "@hacksh/errors";
import { emitKeypressEvents } from "node:readline";
import { PassThrough } from "node:stream";
import type {
  AutocompletePromptState,
  ConfirmPromptState,
  MultiselectPromptState,
  PasswordPromptState,
  Printer,
  PromptState,
  PromptStatus,
  SelectPromptState,
  TerminalInput,
  TextPromptState,
} from "@hacksh/plain-printer";
import { terminalInUseMessage, type TerminalLock } from "./terminal.ts";

export interface SelectOption<T extends string> {
  value: T;
  label?: string;
  hint?: string;
  details?: readonly string[];
}

interface ChoiceOptions<TItem extends SelectOption<string>> {
  message: string;
  options: readonly TItem[];
  sortBy?: (item: NoInfer<TItem>) => string | number;
}

export interface SelectOptions<TItem extends SelectOption<string>> extends ChoiceOptions<TItem> {
  /**
   * The choice selected when the prompt opens. It is not a fallback: in a non-interactive
   * invocation the prompt still rejects with `HackshError` (`detail.kind === "prompt"`, `reason: "non-interactive"`).
   */
  initialValue?: NoInfer<TItem["value"]>;
}

export interface MultiselectOptions<
  TItem extends SelectOption<string>,
> extends ChoiceOptions<TItem> {
  /**
   * The choices selected when the prompt opens. It is not a fallback: in a non-interactive
   * invocation the prompt still rejects with `HackshError` (`detail.kind === "prompt"`, `reason: "non-interactive"`).
   */
  initialValues?: readonly NoInfer<TItem["value"]>[];
  min?: number;
  max?: number;
}

export interface AutocompleteOptions<
  TItem extends SelectOption<string>,
> extends ChoiceOptions<TItem> {
  placeholder?: string;
}

export interface ConfirmOptions {
  message: string;
  /**
   * The answer Enter accepts, `false` when omitted. It is not a fallback: in a non-interactive
   * invocation the prompt still rejects with `HackshError` (`detail.kind === "prompt"`, `reason: "non-interactive"`).
   */
  initialValue?: boolean;
}

export interface TextOptions {
  message: string;
  placeholder?: string;
  validate?(value: string): string | undefined;
}

export interface PasswordOptions {
  message: string;
}

export interface Prompter {
  select<const TItem extends SelectOption<string>>(
    options: SelectOptions<TItem>,
  ): Promise<TItem["value"]>;
  multiselect<const TItem extends SelectOption<string>>(
    options: MultiselectOptions<TItem>,
  ): Promise<TItem["value"][]>;
  autocomplete<const TItem extends SelectOption<string>>(
    options: AutocompleteOptions<TItem>,
  ): Promise<TItem["value"]>;
  confirm(options: ConfirmOptions): Promise<boolean>;
  text(options: TextOptions): Promise<string>;
  password(options: PasswordOptions): Promise<string>;
}

interface Key {
  name?: string;
  ctrl?: boolean;
  meta?: boolean;
  sequence?: string;
}

export interface PromptControllerOptions {
  interactive: boolean;
  /** Why the terminal is not interactive, from `TerminalMode`. */
  nonInteractiveReason?: NonInteractiveReason;
  input: TerminalInput;
  print(event: Parameters<Printer["print"]>[0]): Promise<void>;
  terminal: TerminalLock;
  signal: AbortSignal;
}

interface BufferedKeypress {
  character: string | undefined;
  key: Key;
}

function details(
  kind: PromptKind,
  message: unknown,
  choices?: readonly string[],
): PromptErrorDetails {
  let normalizedMessage: string;
  try {
    normalizedMessage = typeof message === "string" ? message : String(message);
  } catch {
    normalizedMessage = "[Unserializable prompt message]";
  }
  return {
    kind,
    message: normalizedMessage,
    ...(choices === undefined ? {} : { choices }),
  };
}

const nonInteractiveMessages: Record<NonInteractiveReason, string> = {
  ci: "CI is set",
  "stdin-not-tty": "standard input is not a terminal",
  "stderr-not-tty": "standard error is not a terminal",
};

type MakePromptError = (
  reason: PromptErrorReason,
  prompt: PromptErrorDetails,
  message: string,
  cause?: unknown,
) => HackshError;

function validateMessage(
  kind: PromptKind,
  message: unknown,
  makeError: MakePromptError,
  choices?: readonly string[],
): void {
  if (typeof message !== "string" || message.length === 0) {
    throw makeError(
      "invalid-options",
      details(kind, message, choices),
      `Invalid ${kind} prompt: message must be a non-empty string`,
    );
  }
}

function validateChoices<TItem extends SelectOption<string>>(
  kind: "select" | "multiselect" | "autocomplete",
  options: ChoiceOptions<TItem>,
  makeError: MakePromptError,
): PromptErrorDetails {
  const choices = Array.isArray(options?.options)
    ? options.options.map((option) =>
        typeof option === "object" && option !== null && typeof option.value === "string"
          ? option.value
          : "[Invalid choice]",
      )
    : [];
  const prompt = details(kind, options?.message, choices);
  validateMessage(kind, options?.message, makeError, choices);
  if (!Array.isArray(options.options) || options.options.length === 0) {
    throw makeError("invalid-options", prompt, `A ${kind} prompt requires at least one choice`);
  }
  const kindLabel =
    kind === "select" ? "Select" : kind === "multiselect" ? "Multiselect" : "Autocomplete";
  const seen = new Set<string>();
  for (const option of options.options) {
    if (
      typeof option !== "object" ||
      option === null ||
      typeof option.value !== "string" ||
      option.value.length === 0 ||
      (option.label !== undefined && typeof option.label !== "string") ||
      (option.hint !== undefined && typeof option.hint !== "string") ||
      (option.details !== undefined &&
        (!Array.isArray(option.details) ||
          option.details.some((line: unknown) => typeof line !== "string")))
    ) {
      throw makeError(
        "invalid-options",
        prompt,
        `${kindLabel} choices must have valid string values`,
      );
    }
    if (seen.has(option.value)) {
      throw makeError("invalid-options", prompt, `Duplicate ${kind} choice: ${option.value}`);
    }
    seen.add(option.value);
  }
  return prompt;
}

function sortedChoices<TItem extends SelectOption<string>>(
  options: ChoiceOptions<TItem>,
  prompt: PromptErrorDetails,
  makeError: MakePromptError,
): readonly TItem[] {
  const { sortBy } = options;
  if (sortBy === undefined) return options.options;
  if (typeof sortBy !== "function") {
    throw makeError("invalid-options", prompt, "sortBy must be a function");
  }
  let keyType: "string" | "number" | undefined;
  const keyed = options.options.map((item) => {
    let key: string | number;
    try {
      key = sortBy(item);
    } catch (cause) {
      throw makeError("input-error", prompt, "Choice sort key could not be computed", cause);
    }
    if (typeof key !== "string" && (typeof key !== "number" || Number.isNaN(key))) {
      throw makeError("invalid-options", prompt, "sortBy must return a string or a non-NaN number");
    }
    const type = typeof key as "string" | "number";
    if (keyType !== undefined && keyType !== type) {
      throw makeError("invalid-options", prompt, "sortBy keys must all have the same type");
    }
    keyType = type;
    return { item, key };
  });
  // Array.sort is stable; sorting cached keys never calls user code in the comparator.
  keyed.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  return keyed.map(({ item }) => item);
}

const graphemeSegmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });

function deleteTrailingCharacter(value: string): string {
  const last = graphemeSegmenter.segment(value).containing(value.length - 1);
  return last === undefined ? "" : value.slice(0, last.index);
}

function asInput(
  value: TerminalInput,
  prompt: PromptErrorDetails,
  makeError: MakePromptError,
): TerminalInput {
  if (
    typeof value !== "object" ||
    value === null ||
    typeof Reflect.get(value, "on") !== "function" ||
    typeof Reflect.get(value, "removeListener") !== "function" ||
    typeof Reflect.get(value, "resume") !== "function" ||
    typeof Reflect.get(value, "pause") !== "function"
  ) {
    throw makeError("input-error", prompt, "Interactive input is not a readable stream");
  }
  return value;
}

export class PromptController implements Prompter {
  readonly #interactive: boolean;
  readonly #nonInteractiveReason: NonInteractiveReason | undefined;
  readonly #inputValue: TerminalInput;
  readonly #printEvent: PromptControllerOptions["print"];
  readonly #bufferedKeys: BufferedKeypress[] = [];
  readonly #terminal: TerminalLock;
  readonly #signal: AbortSignal;

  constructor(options: PromptControllerOptions) {
    this.#interactive = options.interactive;
    this.#nonInteractiveReason = options.nonInteractiveReason;
    this.#inputValue = options.input;
    this.#printEvent = (event) => options.print(event);
    this.#terminal = options.terminal;
    this.#signal = options.signal;
  }

  readonly #promptError: MakePromptError = (reason, prompt, message, cause) =>
    new HackshError(
      message,
      {
        kind: "prompt",
        reason,
        prompt,
        ...(reason === "non-interactive" && this.#nonInteractiveReason !== undefined
          ? { nonInteractiveReason: this.#nonInteractiveReason }
          : {}),
      },
      cause === undefined ? undefined : { cause },
    );

  #isKnownPromptError(error: unknown): boolean {
    return error instanceof HackshError && error.detail.kind === "prompt";
  }

  async #print(state: PromptState, prompt: PromptErrorDetails): Promise<void> {
    try {
      await this.#printEvent({ type: "prompt", prompt: state });
    } catch (cause) {
      throw this.#promptError("printer-error", prompt, "The prompt could not be displayed", cause);
    }
  }

  async #run<T>(
    prompt: PromptErrorDetails,
    initial: PromptState,
    accept: (character: string, key: Key) => T | undefined,
    update: (character: string, key: Key) => PromptState | undefined,
    submitted: (value: T) => PromptState,
    closed: () => PromptState,
    cancelOnEscape: () => boolean = () => true,
    retainTypeAhead = true,
  ): Promise<T> {
    if (!this.#interactive) {
      const reason = this.#nonInteractiveReason;
      const cause =
        reason === undefined
          ? "in non-interactive mode"
          : `because ${nonInteractiveMessages[reason]}`;
      throw this.#promptError(
        "non-interactive",
        prompt,
        `Cannot request ${prompt.kind} input ${cause}: ${prompt.message}`,
      );
    }
    if (this.#signal.aborted) {
      throw this.#promptError("aborted", prompt, "Prompt aborted", this.#signal.reason);
    }
    const input = asInput(this.#inputValue, prompt, this.#promptError);
    if (!this.#terminal.acquire("prompt")) {
      throw this.#promptError("overlapping", prompt, terminalInUseMessage(this.#terminal.owner));
    }
    let originallyFlowing = false;
    let rawChanged = false;
    let outcome: { ok: true; value: T } | { ok: false; error: unknown };
    try {
      originallyFlowing = input.readableFlowing === true;
      if (input.setRawMode && input.isRaw !== true) {
        input.setRawMode(true);
        rawChanged = true;
      }
      await this.#print(initial, prompt);

      const value = await new Promise<T>((resolve, reject) => {
        const keypressInput = new PassThrough();
        emitKeypressEvents(keypressInput);
        let settled = false;
        let draining = false;
        let finalized = false;
        let shouldDrainTrailing = false;
        let completion: (() => void) | undefined;
        const queuedKeys = this.#bufferedKeys.splice(0);
        const finalize = (): void => {
          if (finalized || !settled || draining) return;
          finalized = true;
          if (
            !shouldDrainTrailing ||
            this.#signal.aborted ||
            input.readableEnded ||
            input.destroyed
          ) {
            cleanup();
            completion?.();
            return;
          }
          let drainDone = false;
          let quietTimer: NodeJS.Timeout | undefined;
          const finishDrain = (): void => {
            if (drainDone) return;
            drainDone = true;
            clearTimeout(quietTimer);
            clearTimeout(maxTimer);
            input.removeListener("data", onDrainData as (...args: never[]) => void);
            input.removeListener("end", finishDrain as (...args: never[]) => void);
            input.removeListener("close", finishDrain as (...args: never[]) => void);
            input.removeListener("error", finishDrain as (...args: never[]) => void);
            this.#signal.removeEventListener("abort", finishDrain);
            completion?.();
          };
          const resetQuiet = (): void => {
            clearTimeout(quietTimer);
            quietTimer = setTimeout(finishDrain, 25);
          };
          const onDrainData = (): void => {
            resetQuiet();
          };
          const maxTimer = setTimeout(finishDrain, 250);
          input.on("data", onDrainData as (...args: never[]) => void);
          input.on("end", finishDrain as (...args: never[]) => void);
          input.on("close", finishDrain as (...args: never[]) => void);
          input.on("error", finishDrain as (...args: never[]) => void);
          this.#signal.addEventListener("abort", finishDrain, { once: true });
          cleanup();
          resetQuiet();
        };
        const finish = (action: () => void, drainTrailing = false): void => {
          if (settled) return;
          settled = true;
          shouldDrainTrailing = !retainTypeAhead && drainTrailing;
          completion = action;
          finalize();
        };
        const fail = (
          reason: PromptErrorReason,
          message: string,
          cause?: unknown,
          drainTrailing = false,
        ): void => {
          finish(() => reject(this.#promptError(reason, prompt, message, cause)), drainTrailing);
        };
        const handleKeypress = async (
          character: string | undefined,
          key: Key = {},
        ): Promise<void> => {
          if (settled) return;
          if ((key.ctrl && key.name === "c") || (key.name === "escape" && cancelOnEscape())) {
            fail("cancelled", "Prompt cancelled", undefined, true);
            return;
          }
          if (key.ctrl && key.name === "d") {
            fail("eof", "Prompt input ended before a value was submitted", undefined, true);
            return;
          }
          try {
            const value = accept(character ?? "", key);
            if (value !== undefined) {
              finish(() => resolve(value), true);
              return;
            }
            const state = update(character ?? "", key);
            if (state) await this.#print(state, prompt);
          } catch (cause) {
            if (this.#isKnownPromptError(cause)) finish(() => reject(cause));
            else fail("input-error", "Prompt input could not be processed", cause);
          }
        };
        const drainKeys = async (): Promise<void> => {
          if (draining || finalized) return;
          draining = true;
          try {
            while (queuedKeys.length > 0) {
              if (settled) {
                if (retainTypeAhead) this.#bufferedKeys.push(...queuedKeys.splice(0));
                else queuedKeys.length = 0;
                break;
              }
              const next = queuedKeys.shift()!;
              await handleKeypress(next.character, next.key);
            }
          } finally {
            draining = false;
            finalize();
          }
        };
        const onKeypress = (character: string | undefined, key: Key = {}): void => {
          queuedKeys.push({ character, key });
          void drainKeys().catch((cause: unknown) =>
            fail("input-error", "Prompt input could not be processed", cause),
          );
        };
        const onEnd = (): void => fail("eof", "Prompt input ended before a value was submitted");
        const onError = (cause: unknown): void => fail("input-error", "Prompt input failed", cause);
        const onAbort = (): void => fail("aborted", "Prompt aborted", this.#signal.reason);
        const mouse = this.#terminal.mouseReports;
        let escapeTimer: NodeJS.Timeout | undefined;
        const onData = (chunk: unknown): void => {
          if (typeof chunk !== "string" && !(chunk instanceof Uint8Array)) {
            fail("input-error", "Prompt input produced a non-byte value");
            return;
          }
          if (!mouse) {
            keypressInput.write(chunk);
            return;
          }
          clearTimeout(escapeTimer);
          const keys = mouse.keys(chunk);
          // Let readline handle a standalone Escape after a short ambiguity window.
          if (mouse.pending)
            escapeTimer = setTimeout(() => keypressInput.write(mouse.flush()), 100);
          if (keys.length) keypressInput.write(keys);
        };
        const cleanup = (): void => {
          clearTimeout(escapeTimer);
          keypressInput.removeListener("keypress", onKeypress);
          keypressInput.destroy();
          input.removeListener("data", onData as (...args: never[]) => void);
          input.removeListener("end", onEnd as (...args: never[]) => void);
          input.removeListener("close", onEnd as (...args: never[]) => void);
          input.removeListener("error", onError as (...args: never[]) => void);
          this.#signal.removeEventListener("abort", onAbort);
        };
        keypressInput.on("keypress", onKeypress);
        input.on("data", onData as (...args: never[]) => void);
        input.on("end", onEnd as (...args: never[]) => void);
        input.on("close", onEnd as (...args: never[]) => void);
        input.on("error", onError as (...args: never[]) => void);
        this.#signal.addEventListener("abort", onAbort, { once: true });
        if (this.#signal.aborted) onAbort();
        input.resume();
        void drainKeys().catch((cause: unknown) =>
          fail("input-error", "Prompt input could not be processed", cause),
        );
      });
      outcome = { ok: true, value };
    } catch (cause) {
      outcome = {
        ok: false,
        error: this.#isKnownPromptError(cause)
          ? cause
          : this.#promptError(
              "input-error",
              prompt,
              "Prompt input could not be initialized",
              cause,
            ),
      };
    }

    let restoreError: Error | undefined;
    try {
      if (rawChanged) input.setRawMode?.(false);
      if (!originallyFlowing) input.pause();
    } catch (cause) {
      restoreError = this.#promptError(
        "input-error",
        prompt,
        "Prompt input could not be restored",
        cause,
      );
    }
    const closeWithFailure = async (failure: unknown): Promise<never> => {
      try {
        await this.#print(closed(), prompt);
      } catch {
        // Preserve the error that terminated the prompt, including an earlier printer failure.
      } finally {
        this.#terminal.release();
      }
      throw failure;
    };
    if (restoreError) return closeWithFailure(restoreError);
    if (!outcome.ok) return closeWithFailure(outcome.error);
    try {
      await this.#print(submitted(outcome.value), prompt);
      return outcome.value;
    } catch (error) {
      try {
        await this.#print(closed(), prompt);
      } catch {
        // The submitted-state failure remains the primary error.
      }
      throw error;
    } finally {
      this.#terminal.release();
    }
  }

  async select<const TItem extends SelectOption<string>>(
    options: SelectOptions<TItem>,
  ): Promise<TItem["value"]> {
    const prompt = validateChoices("select", options, this.#promptError);
    const choices = sortedChoices(options, prompt, this.#promptError);
    let selected =
      options.initialValue === undefined
        ? 0
        : choices.findIndex(({ value }) => value === options.initialValue);
    if (selected < 0) {
      throw this.#promptError(
        "invalid-options",
        prompt,
        `Unknown initial select value: ${String(options.initialValue)}`,
      );
    }
    const hasDetails = choices.some((choice) => choice.details && choice.details.length > 0);
    let detailsOpen = false;
    const state = (status: PromptStatus = "active"): SelectPromptState => ({
      kind: "select",
      message: options.message,
      status,
      value: choices[selected]!.value,
      ...(hasDetails ? { detailsOpen } : {}),
      choices: choices.map(({ value, label, hint, details }, index) => ({
        value,
        label: label ?? value,
        ...(hint === undefined ? {} : { hint }),
        ...(details === undefined ? {} : { details }),
        selected: index === selected,
      })),
    });
    const value = await this.#run<TItem["value"]>(
      prompt,
      state(),
      (_character, key) =>
        key.name === "return" || key.name === "enter" ? choices[selected]!.value : undefined,
      (character, key) => {
        if (hasDetails && !key.ctrl && !key.meta && (key.name === "space" || character === " ")) {
          detailsOpen = !detailsOpen;
          return state();
        }
        if (key.name !== "up" && key.name !== "down") return undefined;
        selected = (selected + (key.name === "up" ? -1 : 1) + choices.length) % choices.length;
        return state();
      },
      () => state("submitted"),
      () => state("closed"),
    );
    return value;
  }

  async multiselect<const TItem extends SelectOption<string>>(
    options: MultiselectOptions<TItem>,
  ): Promise<TItem["value"][]> {
    const prompt = validateChoices("multiselect", options, this.#promptError);
    const choices = sortedChoices(options, prompt, this.#promptError);
    const min = options.min ?? 0;
    const max = options.max ?? choices.length;
    if (!Number.isInteger(min) || min < 0) {
      throw this.#promptError(
        "invalid-options",
        prompt,
        "Multiselect min must be a non-negative integer",
      );
    }
    if (!Number.isInteger(max) || max < 0) {
      throw this.#promptError(
        "invalid-options",
        prompt,
        "Multiselect max must be a non-negative integer",
      );
    }
    if (min > max) {
      throw this.#promptError("invalid-options", prompt, "Multiselect min cannot exceed max");
    }
    if (max > choices.length) {
      throw this.#promptError(
        "invalid-options",
        prompt,
        "Multiselect max cannot exceed the number of choices",
      );
    }
    const selected = new Set<TItem["value"]>();
    if (options.initialValues !== undefined) {
      if (!Array.isArray(options.initialValues)) {
        throw this.#promptError(
          "invalid-options",
          prompt,
          "Multiselect initialValues must be an array",
        );
      }
      const validValues = new Set<string>(choices.map(({ value }) => value));
      for (const initial of options.initialValues) {
        if (typeof initial !== "string" || !validValues.has(initial)) {
          throw this.#promptError(
            "invalid-options",
            prompt,
            `Unknown initial multiselect value: ${String(initial)}`,
          );
        }
        if (selected.has(initial)) {
          throw this.#promptError(
            "invalid-options",
            prompt,
            `Duplicate initial multiselect value: ${initial}`,
          );
        }
        selected.add(initial);
      }
      if (selected.size > max) {
        throw this.#promptError(
          "invalid-options",
          prompt,
          `Multiselect initialValues cannot exceed max (${max})`,
        );
      }
    }
    let cursor = 0;
    let warning: string | undefined;
    const selectedValues = (): TItem["value"][] =>
      choices.filter(({ value }) => selected.has(value)).map(({ value }) => value);
    const state = (
      status: PromptStatus = warning ? "error" : "active",
    ): MultiselectPromptState => ({
      kind: "multiselect",
      message: options.message,
      status,
      values: selectedValues(),
      min,
      max,
      choices: choices.map(({ value, label, hint }, index) => ({
        value,
        label: label ?? value,
        ...(hint === undefined ? {} : { hint }),
        focused: index === cursor,
        selected: selected.has(value),
      })),
      ...(warning === undefined ? {} : { error: warning }),
    });
    return await this.#run<TItem["value"][]>(
      prompt,
      state(),
      (_character, key) => {
        if (key.name !== "return" && key.name !== "enter") return undefined;
        if (selected.size < min) {
          warning = `Select at least ${min} ${min === 1 ? "option" : "options"}`;
          return undefined;
        }
        warning = undefined;
        return selectedValues();
      },
      (character, key) => {
        if (key.name === "return" || key.name === "enter") return state();
        if (key.name === "up" || key.name === "down") {
          warning = undefined;
          cursor = (cursor + (key.name === "up" ? -1 : 1) + choices.length) % choices.length;
          return state();
        }
        if (!key.ctrl && !key.meta && (key.name === "space" || character === " ")) {
          const current = choices[cursor]!.value;
          if (selected.has(current)) {
            selected.delete(current);
            warning = undefined;
          } else if (selected.size >= max) {
            warning = `Select at most ${max} ${max === 1 ? "option" : "options"}`;
          } else {
            selected.add(current);
            warning = undefined;
          }
          return state();
        }
        return undefined;
      },
      () => {
        warning = undefined;
        return state("submitted");
      },
      () => {
        warning = undefined;
        return state("closed");
      },
    );
  }

  async autocomplete<const TItem extends SelectOption<string>>(
    options: AutocompleteOptions<TItem>,
  ): Promise<TItem["value"]> {
    const prompt = validateChoices("autocomplete", options, this.#promptError);
    if (options.placeholder !== undefined && typeof options.placeholder !== "string") {
      throw this.#promptError(
        "invalid-options",
        prompt,
        "Autocomplete placeholder must be a string",
      );
    }
    const choices = sortedChoices(options, prompt, this.#promptError);
    let query = "";
    let selected = -1;
    let filtered = choices;
    const state = (status: PromptStatus = "active"): AutocompletePromptState => ({
      kind: "autocomplete",
      message: options.message,
      status,
      query,
      phase: selected < 0 ? "input" : "select",
      ...(options.placeholder === undefined ? {} : { placeholder: options.placeholder }),
      ...(selected < 0 ? {} : { value: filtered[selected]!.value }),
      choices: filtered.map(({ value, label, hint }, index) => ({
        value,
        label: label ?? value,
        ...(hint === undefined ? {} : { hint }),
        selected: index === selected,
      })),
    });
    return await this.#run<TItem["value"]>(
      prompt,
      state(),
      (_character, key) =>
        selected >= 0 && (key.name === "return" || key.name === "enter")
          ? filtered[selected]!.value
          : undefined,
      (character, key) => {
        if (key.name === "down") {
          if (selected >= filtered.length - 1) return undefined;
          selected += 1;
        } else if (key.name === "up") {
          if (selected < 0) return undefined;
          selected -= 1;
        } else if (key.name === "escape") {
          selected = -1;
        } else {
          if (key.name === "backspace") {
            query = deleteTrailingCharacter(query);
          } else if (!key.ctrl && !key.meta && character.length > 0 && !/\p{Cc}/u.test(character)) {
            query += character;
          } else return undefined;
          selected = -1;
          const search = query.toLowerCase();
          filtered =
            search.length === 0
              ? choices
              : choices.filter(({ value, label }) =>
                  (label ?? value).toLowerCase().includes(search),
                );
        }
        return state();
      },
      () => state("submitted"),
      () => state("closed"),
      () => selected < 0,
    );
  }

  async confirm(options: ConfirmOptions): Promise<boolean> {
    const prompt = details("confirm", options?.message);
    validateMessage("confirm", options?.message, this.#promptError);
    if (options.initialValue !== undefined && typeof options.initialValue !== "boolean") {
      throw this.#promptError("invalid-options", prompt, "Confirm initialValue must be a boolean");
    }
    let value = options.initialValue ?? false;
    const state = (result: boolean, status: PromptStatus = "active"): ConfirmPromptState => ({
      kind: "confirm",
      message: options.message,
      status,
      value: result,
      ...(options.initialValue === undefined ? {} : { defaultValue: options.initialValue }),
    });
    const result = await this.#run<boolean>(
      prompt,
      state(value),
      (character, key) => {
        if (key.name === "return" || key.name === "enter") return value;
        if (!key.ctrl && !key.meta && character.toLowerCase() === "y") return true;
        if (!key.ctrl && !key.meta && character.toLowerCase() === "n") return false;
        return undefined;
      },
      (_character, key) => {
        if (key.name !== "left" && key.name !== "right" && key.name !== "tab") return undefined;
        value = !value;
        return state(value);
      },
      (submitted) => state(submitted, "submitted"),
      () => state(value, "closed"),
    );
    return result;
  }

  async text(options: TextOptions): Promise<string> {
    const prompt = details("text", options?.message);
    validateMessage("text", options?.message, this.#promptError);
    if (options.placeholder !== undefined && typeof options.placeholder !== "string") {
      throw this.#promptError("invalid-options", prompt, "Text placeholder must be a string");
    }
    if (options.validate !== undefined && typeof options.validate !== "function") {
      throw this.#promptError("invalid-options", prompt, "Text validate must be a function");
    }
    let value = "";
    let validationError: string | undefined;
    const state = (
      status: PromptStatus = validationError ? "error" : "active",
    ): TextPromptState => ({
      kind: "text",
      message: options.message,
      status,
      value,
      ...(options.placeholder === undefined ? {} : { placeholder: options.placeholder }),
      ...(validationError === undefined ? {} : { error: validationError }),
    });
    const result = await this.#run<string>(
      prompt,
      state(),
      (_character, key) => {
        if (key.name !== "return" && key.name !== "enter") return undefined;
        let error: string | undefined;
        try {
          error = options.validate?.(value);
        } catch (cause) {
          throw this.#promptError("input-error", prompt, "Text validation failed", cause);
        }
        if (error !== undefined && typeof error !== "string") {
          throw this.#promptError(
            "input-error",
            prompt,
            "Text validation must return a string or undefined",
          );
        }
        validationError = error || undefined;
        return validationError === undefined ? value : undefined;
      },
      (character, key) => {
        if (key.name === "return" || key.name === "enter") return state();
        validationError = undefined;
        if (key.name === "backspace") {
          value = deleteTrailingCharacter(value);
        } else if (!key.ctrl && !key.meta && character.length > 0 && !/\p{Cc}/u.test(character)) {
          value += character;
        } else return undefined;
        return state();
      },
      () => state("submitted"),
      () => state("closed"),
    );
    return result;
  }

  async password(options: PasswordOptions): Promise<string> {
    const prompt = details("password", options?.message);
    validateMessage("password", options?.message, this.#promptError);
    let value = "";
    const state = (status: PromptStatus = "active"): PasswordPromptState => ({
      kind: "password",
      message: options.message,
      status,
    });
    return await this.#run<string>(
      prompt,
      state(),
      (_character, key) => (key.name === "return" || key.name === "enter" ? value : undefined),
      (character, key) => {
        if (key.name === "backspace") {
          value = deleteTrailingCharacter(value);
        } else if (!key.ctrl && !key.meta && character.length > 0 && !/\p{Cc}/u.test(character)) {
          value += character;
        }
        return undefined;
      },
      () => state("submitted"),
      () => state("closed"),
      () => true,
      false,
    );
  }
}
