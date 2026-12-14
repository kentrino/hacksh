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
