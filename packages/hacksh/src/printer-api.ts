import {
  createPrettyPrinter as createBasePrettyPrinter,
  type PrettyPrinterOptions,
  type Printer,
} from "@hacksh/printer";
import { summarizeError } from "./errors.ts";

export { eventStream, resolveTerminalMode } from "@hacksh/printer";
export { filterLogPrinter } from "./logger.ts";
export {
  combinePrinters,
  createFileLogPrinter,
  formatLogRecordJsonl,
  formatLogRecordText,
} from "./log-file.ts";
export type { FileLogPrinter, FileLogPrinterOptions } from "./log-file.ts";

/** Create the fixed human-readable renderer used for pretty output. */
export function createPrettyPrinter(options: PrettyPrinterOptions = {}): Printer {
  return createBasePrettyPrinter({ ...options, summarizeError });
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
  NonInteractiveReason,
  OutputPrintEvent,
  OutputWriter,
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
export type { HackshErrorKind, HackshErrorSummary } from "./errors.ts";
