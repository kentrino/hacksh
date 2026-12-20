import { createTheme } from "@hacksh/theme";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { Box, Text, render, useInput } from "ink";
import { createElement, useEffect, useState, type ReactElement } from "react";
import { ThemeProvider, reduceRun, RunView, type RunAction, type RunStore } from "./index.ts";

const palettes = ["Jade & indigo", "Rose & amber", "Glacier blue"];
const cities = [
  "Tromsø, Norway",
  "Reykjavík, Iceland",
  "Fairbanks, Alaska",
  "Sapporo, Japan",
  "Kushiro, Japan",
  "Inari, Finland",
];
const labels = ["Color palette", "Location", "Scene name", "Render scene?"];
const theme = createTheme({ background: process.env.HACKSH_BACKGROUND });
const color = !process.env.NO_COLOR;
const id = {};
const paletteWait = {};
const framesPerStage = 10;
const stages = [
  "Loading sky palette…",
  "Sampling colors… 25%",
  "Blending colors… 60%",
  "Preparing gradients… 90%",
];

function settings(name: string, location: string, palette: string): RunAction {
  return {
    type: "message",
    title: "Loaded scene settings",
    fields: {
      scene: { name, location, canvas: { width: 960, height: 540 } },
      layers: [
        { name: "Sky", palette },
        { name: "Stars", count: 128 },
      ],
      animated: true,
      seed: 42,
      outputFile: null,
    },
  };
}
const introStore = reduceRun(undefined, [settings("Aurora", "Sapporo, Japan", palettes[0]!)]);
function Preview(): ReactElement {
  const [fail, setFail] = useState(false);
  const [intro, setIntro] = useState(true);
  const [answers, setAnswers] = useState<string[]>([]);
  const [value, setValue] = useState("");
  const [cursor, setCursor] = useState(0);
  const [frames, setFrames] = useState<string[]>([]);
  const [status, setStatus] = useState<"running" | "done" | "failed">("running");
  const [loadingFrame, setLoadingFrame] = useState(0);
  const script = "src/preview-render.ts";
  const command = "node " + script + (fail ? " --fail" : "");
  const step = answers.length;
  const started = step === 4;
  const stage = stages[Math.floor(loadingFrame / framesPerStage)];
  const loading = started && stage !== undefined;
  useEffect(() => {
    if (!loading) return;
    const timer = setInterval(() => setLoadingFrame((frame) => frame + 1), 90);
    return () => clearInterval(timer);
  }, [loading]);
  const choices =
    step === 0
      ? palettes
      : cities.filter((city) => city.toLowerCase().includes(value.toLowerCase()));
  useEffect(() => {
    if (!intro && !started) return;
    process.stdout.write("\x1b[?1000h\x1b[?1006h");
    return () => {
      process.stdout.write("\x1b[?1006l\x1b[?1000l");
    };
  }, [intro, started]);
  useEffect(() => {
    if (!started || loading) return;
    const child = spawn(process.execPath, fail ? [script, "--fail"] : [script], {
      cwd: new URL("../", import.meta.url),
      stdio: ["ignore", "pipe", "ignore"],
    });
    const reader = createInterface({ input: child.stdout });
    reader.on("line", (line) => setFrames((old) => [...old, line]));
    child.on("error", () => setStatus("failed"));
    child.on("close", (code) => setStatus(code === 0 ? "done" : "failed"));
    return () => {
      reader.close();
      child.removeAllListeners("close");
      child.kill();
    };
  }, [started, loading, fail]);
  function finish() {
    if (status === "done") result = store.outputs.join("");
    if (status === "failed") {
      process.exitCode = 1;
      failure = ["× " + command, ...frames].join("\n") + "\n";
    }
    app.clear();
    app.unmount();
  }
  useInput((input, key) => {
    if (
      key.escape ||
      ((intro || started) && input === "q") ||
      (status !== "running" && key.return)
    ) {
      finish();
      return;
    }
    if (intro) {
      if (input === "f") {
        setFail(true);
        setIntro(false);
        setAnswers([palettes[0]!, cities[3]!, "Aurora", "Yes"]);
        setLoadingFrame(stages.length * framesPerStage);
      } else if (key.return) setIntro(false);
      return;
    }
    if (started) {
      if (input === "r") {
        setFail(false);
        setIntro(true);
        setFrames([]);
        setLoadingFrame(0);
        setStatus("running");
        setAnswers([]);
      }
      return;
    }
    if (step === 3) {
      if (key.leftArrow || key.rightArrow || key.tab) {
        setCursor((old) => 1 - old);
        return;
      }
      const choice = input.toLowerCase();
      if (!key.return && choice !== "y" && choice !== "n") return;
      if (choice === "y" || (key.return && cursor === 1)) setAnswers([...answers, "Yes"]);
      else setAnswers([]);
      setCursor(0);
      return;
    }
    if (key.return) {
      const answer = step === 2 ? value.trim() || "Aurora" : choices[cursor];
      if (!answer) return;
      setAnswers([...answers, answer]);
      setCursor(0);
      setValue("");
    } else if (step !== 2 && (key.upArrow || key.downArrow) && choices.length) {
      setCursor((cursor + (key.upArrow ? -1 : 1) + choices.length) % choices.length);
    } else if (step > 0) {
      if (key.backspace || key.delete) setValue((old) => Array.from(old).slice(0, -1).join(""));
      else if (!key.ctrl && !key.meta && input && !/\p{Cc}/u.test(input))
        setValue((old) => old + input);
      setCursor(0);
    }
  });
  if (intro)
    return createElement(
      Box,
      { flexDirection: "column" },
      createElement(
        Text,
        { color: color ? theme.gray : undefined },
        "Click fields · Enter continue · f preview failure · q quit",
      ),
      createElement(RunView, { store: introStore, color, initialExpanded: [0] }),
    );
  const summary = answers.map((answer, i) => labels[i] + "   " + answer);
  if (!started) {
    const prompt: NonNullable<RunStore["prompt"]> = {
      title: labels[step]!,
      context: summary,
      ...(step === 3
        ? { confirm: cursor === 1 }
        : step === 0
          ? {}
          : {
              input: value,
              editing: true,
              placeholder: step === 1 ? "Search cities or countries" : "Aurora",
            }),
      ...(step >= 2
        ? {}
        : { choices: choices.map((label, i) => ({ label, selected: i === cursor })) }),
      help: [
        "↑↓ choose · Enter confirm · Esc quit",
        "Type to filter · ↑↓ move · Enter select · Esc quit",
        "Enter accept · Esc quit",
        "←/→ switch · y render · n start over · Enter confirm",
      ][step]!,
    };
    return createElement(RunView, {
      store: reduceRun(undefined, [{ type: "prompt", prompt }]),
      color,
    });
  }
  const actions: RunAction[] = summary.map((title) => ({
    type: "message",
    title: "✓ " + title,
    completed: true,
  }));
  actions.push(settings(answers[2]!, answers[1]!, answers[0]!));
  actions.push({
    type: "wait",
    id: paletteWait,
    frame: loadingFrame,
    message: stage ?? "Sky palette loaded",
    status: loading ? "active" : "done",
  });
  if (!loading)
    actions.push({
      type: "command",
      id,
      name: "node",
      invocation: "$ " + command,
      status,
    });
  for (const [i, text] of frames.entries()) {
    actions.push({ type: "line", id, text });
    if (i % 3 === 2)
      actions.push({
        type: "verbose",
        text: `Pass ${(i + 1) / 3} · ${text.split("  ")[0]} complete`,
      });
  }
  if (status === "done") {
    const ink = [48, 215, 81][palettes.indexOf(answers[0]!)];
    const art = "▁▂▄▆█▆▃▂▃▅▇▅▂▁";
    actions.push(
      { type: "output", text: answers[2] + " · " + answers[1] + "\n" },
      {
        type: "output",
        text: (color ? `\x1b[38;5;${ink}m${art}\x1b[0m` : art) + "  " + answers[0] + "\n",
      },
    );
  }
  const store = reduceRun(undefined, actions);
  return createElement(
    Box,
    { flexDirection: "column" },
    createElement(
      Text,
      { color: color ? theme.gray : undefined },
      status !== "running"
        ? "v verbose · o outputs · r restart · Enter / q finish"
        : "v verbose · o outputs · r restart · q quit",
    ),
    createElement(RunView, { store, color, initialVerbose: true }),
  );
}
if (!process.stdin.isTTY || !process.stdout.isTTY) throw new Error("Run the preview in a terminal");
let result = "";
let failure = "";
const app = render(createElement(ThemeProvider, { theme }, createElement(Preview)), {
  interactive: true,
});
await app.waitUntilExit();
if (result) process.stdout.write(result);
if (failure) process.stderr.write(failure);
process.stdin.pause();
process.exit(process.exitCode ?? 0);
