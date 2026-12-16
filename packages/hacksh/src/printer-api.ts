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
export type { HackshErrorSummary, HackshErrorSummaryKind as HackshErrorKind } from "./errors.ts";
