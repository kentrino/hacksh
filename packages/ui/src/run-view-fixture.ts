// Render fixed states in a PTY so tests can inspect terminal cells and mouse input.
import { createTheme } from "@hacksh/theme";
import { render } from "ink";
import { createElement } from "react";
import { ThemeProvider, reduceRun, RunView, type RunAction } from "./index.ts";

const state = process.argv[2];
function actions(): RunAction[] {
  if (state === "sections") {
    const cmdId = {};
    return [
      { type: "message", title: "Start" },
      { type: "verbose", text: "early trace" },
      { type: "command", id: cmdId, name: "node", invocation: "$ node run.mjs" },
      { type: "line", id: cmdId, text: "cmd line 1" },
      { type: "line", id: cmdId, text: "cmd line 2" },
      { type: "message", title: "Done" },
      { type: "verbose", text: "tail trace 1" },
      { type: "verbose", text: "tail trace 2" },
      { type: "output", text: '{\n  "value": 42\n}\n' },
    ];
  }
  if (state === "verbose-scroll")
    return [
      ...Array.from({ length: 12 }, (_, i) => ({
        type: "verbose" as const,
        text: "trace " + i,
      })),
      { type: "message", title: "final log" },
      { type: "output", text: Array.from({ length: 8 }, (_, i) => "out " + i).join("\n") + "\n" },
    ];
  if (state === "history")
    return [
      ...Array.from({ length: 2000 }, (_, i) => ({
        type: "message" as const,
        title: "history " + i,
      })),
      { type: "line", text: "日本語".repeat(10) },
      { type: "message", title: "ready log" },
    ];
  return [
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
        },
  ];
}

process.stdout.write("\x1b[?1000h\x1b[?1006h");
render(
  createElement(
    ThemeProvider,
    { theme: createTheme() },
    createElement(RunView, {
      store: reduceRun(undefined, actions()),
      color: true,
      initialExpanded: state === "fields" ? [0] : [],
    }),
  ),
);
