export const ghosttyDark = {
  background: "#282c34",
  foreground: "#ffffff",
  cursor: "#ffffff",
  cursorAccent: "#282c34",
  selectionBackground: "#5a7898",
  selectionForeground: "#ffffff",
  black: "#1d1f21",
  red: "#cc6666",
  green: "#b5bd68",
  yellow: "#f0c674",
  blue: "#81a2be",
  magenta: "#b294bb",
  cyan: "#8abeb7",
  white: "#c5c8c6",
} as const;

export type Palette = Readonly<Record<keyof typeof ghosttyDark, string>>;

export const tangoLight = {
  background: "#ffffff",
  foreground: "#2e3434",
  cursor: "#2e3434",
  cursorAccent: "#ffffff",
  selectionBackground: "#accef7",
  selectionForeground: "#2e3434",
  black: "#2e3436",
  red: "#cc0000",
  green: "#4e9a06",
  yellow: "#8e7700",
  blue: "#3465a4",
  magenta: "#75507b",
  cyan: "#05727e",
  white: "#6a6a6a",
} as const satisfies Palette;
