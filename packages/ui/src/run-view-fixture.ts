// Render fixed states in a PTY so tests can inspect terminal cells and mouse input.
import { createTheme } from "@hacksh/theme";
import { render } from "ink";
import { createElement } from "react";
import { ThemeProvider, reduceRun, RunView, type RunAction } from "./index.ts";

const state = process.argv[2];
const action: RunAction =
  state === "fields"
    ? {
        type: "message",
        title: "Loaded scene settings",
        fields: {
          scene: { name: "Aurora", location: "Sapporo", canvas: { width: 960, height: 540 } },
          layers: [{ palette: "Jade & indigo" }, { count: 128 }],
          animated: true,
          seed: 42,
          outputFile: null,
        },
      }
    : {
        type: "prompt",
        prompt: {
          title: "Location",
          context: ["Color palette   Jade"],
          help: "Enter to accept",
          ...(state === "confirm"
            ? { confirm: false }
            : {
                input: state === "text" ? "夜空" : "",
                editing: true,
                placeholder: "Search cities or countries",
                choices: [{ label: "Sapporo", selected: true }],
              }),
        },
      };

process.stdout.write("\x1b[?1000h\x1b[?1006h");
render(
  createElement(
    ThemeProvider,
    { theme: createTheme() },
    createElement(RunView, {
      store: reduceRun(undefined, [action]),
      color: true,
      initialExpanded: [0],
    }),
  ),
);
