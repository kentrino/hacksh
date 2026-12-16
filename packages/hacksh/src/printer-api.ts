import {
  createPrettyPrinter as createBasePrettyPrinter,
  type PrettyPrinterOptions,
  type Printer,
} from "@hacksh/printer";

export { eventStream, resolveTerminalMode } from "@hacksh/printer";
export {
  filterLogPrinter,
  combinePrinters,
  createFileLogPrinter,
  formatLogRecordJsonl,
  formatLogRecordText,
} from "@hacksh/logging";
export type { FileLogPrinter, FileLogPrinterOptions } from "@hacksh/logging";

/** Create the fixed human-readable renderer used for pretty output. */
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
  PrettyPrinterOptions,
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
} from "@hacksh/printer";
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
