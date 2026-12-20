import type { $ZodIssue } from "zod/v4/core";

export type ConfigScope = "project" | "user";

/** Config file and key that supplied an option value. */
export interface ConfigValueOrigin {
  readonly scope: ConfigScope;
  readonly file: string;
  readonly keyPath: readonly string[];
}

/** Why prompts cannot run: the first of `CI` set, stdin not a TTY, stderr not a TTY. */
export type NonInteractiveReason = "ci" | "stdin-not-tty" | "stderr-not-tty";

export interface ExecCommand {
  file: string;
  args: readonly string[];
  cwd: string | undefined;
}

export type ExecFailure = {
  status: "failed";
  command: ExecCommand;
  stdout: string;
  stderr: string;
} & (
  | { reason: "exit-code"; exitCode: number }
  | { reason: "signal"; signal: string }
  | { reason: "spawn"; error: Error }
  | { reason: "timeout" | "aborted" | "output-limit" }
  | { reason: "non-interactive" | "overlapping" }
);

export type ExecFailureReason = ExecFailure["reason"];

export type UsageErrorReason =
  | "unknown-command"
  | "missing-command"
  | "invalid-arguments"
  | "invalid-environment";

/**
 * Where a usage failure happened.
 * hacksh sets these fields. They do not include the command object.
 */
export interface UsageErrorRoute {
  commandPath: readonly string[];
  /** Unknown command token. Set for `unknown-command` only. */
  token?: string;
  /** Visible subcommand keys. Hidden commands are omitted. */
  candidates?: readonly string[];
  /** Close visible subcommand names for `unknown-command`. Omitted when empty. */
  suggestions?: readonly string[];
}

export type ValidationIssueReason =
  | "missing-value"
  | "unexpected-value"
  | "invalid-boolean"
  | "unexpected-argument"
  | "missing-argument"
  | "invalid-value"
  | "invalid-json"
  | "duplicate-option";

/** One validation failure. */
export interface ValidationIssue {
  readonly arg: string;
  readonly message: string;
  readonly reason: ValidationIssueReason;
  readonly option?: string;
  readonly positional?: number;
  readonly env?: string;
  readonly config?: ConfigValueOrigin;
  readonly index?: number;
  readonly suggestions?: readonly string[];
  readonly zod?: $ZodIssue;
}

/** One validation failure, without schema-library-specific details. */
export interface ValidationIssueSummary {
  readonly arg: string;
  readonly message: string;
  readonly reason: ValidationIssueReason;
  readonly option?: string;
  readonly positional?: number;
  readonly env?: string;
  readonly config?: ConfigValueOrigin;
  readonly index?: number;
  readonly suggestions?: readonly string[];
}

export type ConfigErrorReason = "read" | "parse" | "invalid-shape";

export type PromptKind =
  | "select"
  | "multiselect"
  | "autocomplete"
  | "confirm"
  | "text"
  | "password";

export type PromptErrorReason =
  | "non-interactive"
  | "cancelled"
  | "aborted"
  | "eof"
  | "overlapping"
  | "invalid-options"
  | "input-error"
  | "printer-error";

export interface PromptErrorDetails {
  kind: PromptKind;
  message: string;
  choices?: readonly string[];
}

export type StdinErrorReason =
  | "tty"
  | "empty"
  | "invalid-json"
  | "invalid-value"
  | "consumed"
  | "overlapping"
  | "aborted"
  | "input-error";

export interface StdinIssue {
  message: string;
  path?: readonly PropertyKey[];
  code?: string;
}

export interface StdinIssueSummary {
  readonly message: string;
  readonly path?: readonly (string | number)[];
  readonly code?: string;
}

export type PipeErrorReason =
  | "invalid-value"
  | "not-serializable"
  | "duplicate"
  | "missing"
  | "closed"
  | "disconnected"
  | "write-error";

export type HackshErrorDetail =
  | { kind: "error" }
  | { kind: "usage"; reason?: UsageErrorReason | (string & {}); route?: UsageErrorRoute }
  | {
      kind: "validation";
      reason: "invalid-arguments";
      issues: readonly ValidationIssue[];
      route?: UsageErrorRoute;
    }
  | { kind: "config"; reason: ConfigErrorReason; file: string; line?: number; column?: number }
  | { kind: "exec"; result: ExecFailure }
  | { kind: "exit"; exitCode: number }
  | { kind: "pipe"; reason: PipeErrorReason; issues?: readonly StdinIssue[] }
  | {
      kind: "prompt";
      reason: PromptErrorReason;
      prompt: PromptErrorDetails;
      nonInteractiveReason?: NonInteractiveReason;
    }
  | { kind: "stdin"; reason: StdinErrorReason; line?: number; issues?: readonly StdinIssue[] };

export type HackshErrorKind = HackshErrorDetail["kind"];

export type ErrorDetailOf<K extends HackshErrorKind> = Extract<HackshErrorDetail, { kind: K }>;
