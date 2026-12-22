import { createTheme, type Theme } from "@hacksh/theme";
import { renderToString } from "ink";
import { createElement } from "react";
import {
  finalTreeRows,
  LogRows,
  type LogHistory,
  HelpView,
  type HelpSection,
  ThemeProvider,
  RunView,
  reduceRun,
  type RunStore,
} from "@hacksh/ui";
import type { UsageSummary, PromptState } from "@hacksh/plain-printer";
import { terminalBackground } from "./terminal-background.ts";
export function renderHelp(
  usage: UsageSummary,
  sections: readonly HelpSection[],
  color: boolean,
  env: Readonly<Record<string, string | undefined>>,
  columns = process.stdout.columns || 80,
) {
  const theme = createTheme({ background: terminalBackground(env) });
  return renderToString(
    createElement(
      ThemeProvider,
      { theme },
      createElement(HelpView, { ...usage, sections, columns, color }),
    ),
    { columns },
  );
}

/** Render the final tree in bounded Ink frames even for long sessions. */
export function renderTree(store: RunStore, history: LogHistory, color: boolean, theme: Theme) {
  const width = process.stderr.columns || 80;
  const rows = finalTreeRows(history, store, width);
  const frames: string[] = [];
  const batchSize = 128;
  for (let i = 0; i < rows.length; i += batchSize) {
    const lines = rows.slice(i, i + batchSize);
    frames.push(
      renderToString(
        createElement(ThemeProvider, { theme }, createElement(LogRows, { lines, width, color })),
        { columns: width },
      ) + "\n",
    );
  }
  return frames.join("");
}

export function promptFrame(state: PromptState, color: boolean, theme: Theme) {
  const prompt: NonNullable<RunStore["prompt"]> = {
    title: state.message,
    error: state.error,
    ...promptBody(state),
  };
  const store = reduceRun(undefined, [{ type: "prompt", prompt }]);
  return renderToString(
    createElement(ThemeProvider, { theme }, createElement(RunView, { store, color })),
    {
      columns: process.stderr.columns,
    },
  );
}

function promptBody(state: PromptState) {
  switch (state.kind) {
    case "text":
      return {
        input: state.value,
        placeholder: state.placeholder,
        editing: true,
        help: "type to edit · Enter submit · Esc cancel",
      };
    case "password":
      return {
        input: "",
        placeholder: "(input hidden)",
        editing: false,
        help: "input hidden · Enter submit · Esc cancel",
      };
    case "autocomplete":
      return {
        input: state.query,
        placeholder: state.placeholder,
        editing: state.phase === "input",
        choices: state.choices,
        help:
          state.phase === "input"
            ? "INPUT · type to filter · ↓ select · Esc cancel"
            : "SELECT · ↑/↓ move · Enter choose · Esc edit",
      };
    case "select": {
      const hasDetails = state.choices.some(
        (choice) => choice.details && choice.details.length > 0,
      );
      return {
        choices: state.choices,
        detailsOpen: state.detailsOpen,
        help: hasDetails
          ? state.detailsOpen
            ? "↑/↓ move · Space hide help · Enter select · Esc cancel"
            : "↑/↓ move · Space help · Enter select · Esc cancel"
          : "↑/↓ move · Enter select · Esc cancel",
      };
    }
    case "multiselect":
      return {
        choices: state.choices,
        multiselect: true,
        help: `${state.values.length} selected · ↑/↓ move · Space toggle · Enter submit · Esc cancel`,
      };
    case "confirm":
      return {
        confirm: state.value,
        help: "←/→ switch · y/n choose · Enter confirm · Esc cancel",
      };
  }
}
