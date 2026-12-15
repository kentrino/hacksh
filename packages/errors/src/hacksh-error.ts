import type { HackshErrorDetail, HackshErrorKind } from "./detail.ts";
import { assertExitCode } from "./exit-code.ts";

const HACKSH_ERROR_KINDS: ReadonlySet<string> = new Set<HackshErrorKind>([
  "error",
  "usage",
  "validation",
  "config",
  "exec",
  "exit",
  "pipe",
  "prompt",
  "stdin",
]);

function normalizeDetail(detail: unknown): HackshErrorDetail {
  if (typeof detail !== "object" || detail === null || Array.isArray(detail)) {
    throw new TypeError("HackshError detail must be an object with a valid kind");
  }
  const kind = (detail as { kind?: unknown }).kind;
  if (typeof kind !== "string" || !HACKSH_ERROR_KINDS.has(kind)) {
    throw new TypeError(
      `HackshError detail must have a valid kind, received ${JSON.stringify(kind)}`,
    );
  }
  const typedDetail = detail as HackshErrorDetail;
  if (typedDetail.kind === "exit") {
    assertExitCode(typedDetail.exitCode);
  }
  if (
    typedDetail.kind === "prompt" &&
    typedDetail.reason !== "non-interactive" &&
    "nonInteractiveReason" in typedDetail
  ) {
    const { nonInteractiveReason: _, ...rest } = typedDetail;
    return rest;
  }
  return { ...typedDetail };
}

/** An expected CLI failure with structured detail stored in a non-enumerable private field. */
export class HackshError extends Error {
  readonly #detail: HackshErrorDetail;

  constructor(message = "", detail: HackshErrorDetail = { kind: "error" }, options?: ErrorOptions) {
    const normalized = normalizeDetail(detail);
    super(message, options);
    this.name = new.target.name;
    this.#detail = normalized;
  }

  get detail(): HackshErrorDetail {
    return this.#detail;
  }
}
