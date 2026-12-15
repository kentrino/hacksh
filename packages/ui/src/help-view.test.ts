import { renderToString } from "ink";
import { createElement } from "react";
import stringWidth from "string-width";
import { expect, it } from "vite-plus/test";
import { HelpView } from "./help-view.ts";

function help(columns: number) {
  return renderToString(
    createElement(HelpView, {
      name: "preview",
      version: "1.0",
      synopsis: "preview [OPTIONS]",
      color: false,
      columns,
      sections: [
        {
          title: "OPTIONS",
          rows: [
            {
              label: "--色",
              description: "Choose a color",
              notes: ["Default: jade"],
              env: "COLOR",
            },
            {
              label: "--profile",
              description: "Target profile",
              choices: ["dev", "staging", "prod"],
              selected: "dev",
              notes: [],
            },
            { label: "-h, --help", description: "Show help", notes: [] },
          ],
        },
      ],
    }),
    { columns },
  );
}

it("aligns descriptions by terminal width and separates option metadata", () => {
  const text = help(80);
  expect(text).toContain("◆ preview  v1.0");
  expect(text).toContain("--色        Choose a color\n                Default: jade\n      $COLOR");
  expect(text).toContain("-h, --help  Show help");
  expect(text).toContain("Target profile (dev*, staging, prod)");
  expect(text).not.toContain("\x1b");
});

it("stacks descriptions below flags in a narrow terminal", () => {
  const text = help(36);
  expect(text).toContain("--色\n      Choose a color");
  expect(text.split("\n").every((line) => stringWidth(line) <= 36)).toBe(true);
});
