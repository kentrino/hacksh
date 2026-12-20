import {
  createPlainPrinter as createBasePrettyPrinter,
  type PlainPrinterOptions as PrettyPrinterOptions,
  type Printer,
} from "@hacksh/plain-printer";

export {
  createPlainPrinter as plain,
  type PlainPrinterOptions,
  eventStream,
  resolveTerminalMode,
} from "@hacksh/plain-printer";
export { formatLogRecordJsonl, formatLogRecordText } from "@hacksh/logging";
export {
  filterLogPrinter,
  combinePrinters,
  createFileLogPrinter,
  type FileLogPrinter,
} from "./log-printer.ts";
export type { FileLogPrinterOptions } from "@hacksh/logging";

/** @deprecated Use plain() for the same linear output. */
export function createPrettyPrinter(options: PrettyPrinterOptions = {}): Printer {
  return createBasePrettyPrinter(options);
}
export type {
  AutocompletePromptState,
  ConfirmPromptState,
  ErrorPrintEvent,
  ExecOutputPrintEvent,
  ExecPrintEvent,
  LogKind,
  LogPrintEvent,
  LogProperties,
  LogRecord,
  MultiselectChoiceState,
  MultiselectPromptState,
  NonInteractiveReason,
  OutputPrintEvent,
  OutputWriter,
  PasswordPromptState,
  PlainPrinterOptions as PrettyPrinterOptions,
  Printer,
  PrintEvent,
  PrintStream,
  PromptChoiceState,
  PromptPrintEvent,
  PromptState,
  PromptStatus,
  ResolveTerminalModeOptions,
  SelectPromptState,
  StreamColors,
  SymbolSet,
  TerminalInput,
  TerminalMode,
  TerminalOutput,
  TextPromptState,
  UsagePrintEvent,
  VersionPrintEvent,
  WaitEnd,
  WaitPrintEvent,
  WaitState,
} from "@hacksh/plain-printer";
import type { HackshErrorSummary, HackshErrorSummaryKind } from "./errors.ts";
export type { HackshErrorSummary, HackshErrorSummaryKind };

/**
 * @deprecated Use {@link HackshErrorSummaryKind} instead. `HackshErrorKind` on `hacksh/printer`
 * will be removed in the next breaking release; import `HackshErrorKind` from `hacksh` for the
 * 9 `HackshError` detail kinds.
 *
 * @example
 * ```ts
 * // Before:
 * // import type { HackshErrorKind } from "hacksh/printer";
 * // After:
 * import type { HackshErrorSummaryKind } from "hacksh/printer";
 * ```
 */
export type HackshErrorKind = HackshErrorSummaryKind;
