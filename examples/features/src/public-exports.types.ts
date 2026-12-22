import type * as Main from "hacksh";
import type * as Printer from "hacksh/printer";

// @ts-expect-error OutputOptions is not exported from the main entry point
export type OutputOptions = Main.OutputOptions;
// @ts-expect-error OutputOptions is not exported from the printer entry point
export type PrinterOutputOptions = Printer.OutputOptions;
// @ts-expect-error ValidationIssue belongs to the main entry point
export type PrinterValidationIssue = Printer.ValidationIssue;
// @ts-expect-error StdinIssueSummary belongs to the main entry point
export type PrinterStdinIssueSummary = Printer.StdinIssueSummary;
// @ts-expect-error HackshErrorSummary belongs to the printer entry point
export type MainErrorSummary = Main.HackshErrorSummary;
// @ts-expect-error HackshErrorSummaryKind belongs to the printer entry point
export type MainErrorSummaryKind = Main.HackshErrorSummaryKind;

export const summaryThrownKind: Printer.HackshErrorSummaryKind = "thrown";
export const summaryUnexpectedKind: Printer.HackshErrorSummaryKind = "unexpected";

// @ts-expect-error "thrown" is summary-only and not a HackshErrorKind on hacksh
export const detailThrownKind: Main.HackshErrorKind = "thrown";
// @ts-expect-error "unexpected" is summary-only and not a HackshErrorKind on hacksh
export const detailUnexpectedKind: Main.HackshErrorKind = "unexpected";

type Exact<A, B> =
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : never;
type KeysOfUnion<T> = T extends unknown ? keyof T : never;

export const deprecatedPrinterErrorKindEqualsSummaryKind: Exact<
  Printer.HackshErrorKind,
  Printer.HackshErrorSummaryKind
> = true;
export const summaryKindEqualsSummaryField: Exact<
  Printer.HackshErrorSummaryKind,
  Printer.HackshErrorSummary["kind"]
> = true;

// Pin published union discriminants and absence of schemaVersion against bundled declarations.
export const printEventTypesPinned: Exact<
  Printer.PrintEvent["type"],
  | "raw"
  | "notice"
  | "task"
  | "usage"
  | "version"
  | "error"
  | "log"
  | "prompt"
  | "wait"
  | "output"
  | "exec"
  | "exec-output"
> = true;
export const errorKindsPinned: Exact<
  Main.HackshErrorKind,
  "error" | "usage" | "validation" | "config" | "exec" | "exit" | "prompt" | "stdin" | "pipe"
> = true;
export const summaryKindsPinned: Exact<
  Printer.HackshErrorSummaryKind,
  | "error"
  | "usage"
  | "validation"
  | "config"
  | "exec"
  | "exit"
  | "prompt"
  | "stdin"
  | "pipe"
  | "thrown"
  | "unexpected"
> = true;
export const exitCodeCategoriesPinned: Exact<
  Main.ExitCodeCategory,
  "usage" | "stdin" | "pipe" | "error" | "unexpected"
> = true;
export const printEventOmitsSchemaVersion: Exact<
  Extract<KeysOfUnion<Printer.PrintEvent>, "schemaVersion">,
  never
> = true;
export const usageSummaryOmitsSchemaVersion: Exact<
  Extract<keyof Main.UsageSummary, "schemaVersion">,
  never
> = true;
export const commandTreeOmitsSchemaVersion: Exact<
  Extract<keyof Main.CommandTreeNode, "schemaVersion">,
  never
> = true;
