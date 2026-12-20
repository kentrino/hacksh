import { Box, Text } from "ink";
import { type ReactElement, createElement as h } from "react";
import stringWidth from "string-width";
import { useTheme } from "./theme.ts";

export interface HelpSection {
  title: string;
  rows: readonly {
    label: string;
    description: string | undefined;
    notes: readonly string[];
    choices?: readonly string[];
    selected?: string;
    env?: string;
  }[];
}

interface Props {
  name: string;
  version?: string;
  description?: string;
  synopsis: string;
  sections: readonly HelpSection[];
  columns: number;
  color: boolean;
}

export function HelpView({
  name,
  version,
  description,
  synopsis,
  sections,
  columns,
  color,
}: Props): ReactElement {
  const theme = useTheme();
  const accent = color ? theme.strongGreen : undefined;
  const labelColor = color ? theme.strongCyan : undefined;
  const muted = color ? theme.gray : undefined;
  const indent = columns >= 32 ? 2 : 0;
  return h(
    Box,
    { flexDirection: "column", paddingX: indent },
    h(
      Text,
      { color: accent, bold: color },
      "◆ ",
      name,
      version && h(Text, { color: muted }, "  v" + version),
    ),
    description && h(Text, null, description),
    h(
      Box,
      { marginTop: 1, flexDirection: "column" },
      h(Text, { color: accent, bold: color }, "USAGE"),
      h(Box, { paddingLeft: indent }, h(Text, { color: labelColor }, synopsis)),
    ),
    sections.map(({ title, rows }) => {
      const width = Math.max(...rows.map((row) => stringWidth(row.label))) + 2;
      const stacked = columns - indent * 3 - width < 32;
      const bodyWidth = columns - indent * 3 - (stacked ? indent : width);
      function metadata(notes: readonly string[]) {
        const line = notes.join("  ·  ");
        return stringWidth(line) <= bodyWidth ? line : notes.join("\n");
      }
      return h(
        Box,
        { key: title, flexDirection: "column", marginTop: 1 },
        h(Text, { color: accent, bold: color }, title),
        rows.map(({ label, description: body, notes, choices, selected, env }, i) =>
          h(
            Box,
            {
              key: i,
              paddingLeft: indent,
              flexDirection: "column",
              marginTop: stacked && i ? 1 : 0,
            },
            h(
              Box,
              { flexDirection: stacked ? "column" : "row" },
              h(
                Box,
                { width: stacked ? undefined : width, flexShrink: 0 },
                h(Text, { color: labelColor }, label),
              ),
              (body || choices || notes.length > 0) &&
                h(
                  Box,
                  { flexDirection: "column", flexGrow: 1, paddingLeft: stacked ? indent : 0 },
                  (body || choices) &&
                    h(
                      Text,
                      null,
                      body,
                      choices &&
                        h(
                          Text,
                          null,
                          h(Text, { color: muted }, body ? " (" : "("),
                          choices.map((value, index) =>
                            h(
                              Text,
                              { key: index },
                              index > 0 && h(Text, { color: muted }, ", "),
                              value === selected
                                ? h(Text, { bold: color }, value, color ? "" : "*")
                                : h(Text, { color: muted }, value),
                            ),
                          ),
                          h(Text, { color: muted }, ")"),
                        ),
                    ),
                  notes.length > 0 && h(Text, { color: muted }, metadata(notes)),
                ),
            ),
            env && h(Box, { paddingLeft: indent }, h(Text, { color: muted }, "$" + env)),
          ),
        ),
      );
    }),
  );
}
