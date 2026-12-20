import { wcagContrast } from "culori/fn";
import { expect, it } from "vite-plus/test";
import { createTheme, hues, ghosttyDark, tangoLight } from "./index.ts";

it.each([ghosttyDark.background, "#000000", "#ffffff", "#002b36", "#fdf6e3", "#777777"])(
  "orders strokes and text by contrast on %s",
  (background) => {
    const theme = createTheme({ background });
    const contrast = (color: string) => wcagContrast(background, color);
    for (const value of Object.values(theme)) expect(value).toMatch(/^#[0-9a-f]{6}$/iu);
    for (const hue of hues) {
      const name = (hue[0]!.toUpperCase() + hue.slice(1)) as Capitalize<typeof hue>;
      expect(contrast(theme[hue])).toBeGreaterThanOrEqual(3);
      expect(contrast(theme[`strong${name}`])).toBeGreaterThanOrEqual(4.5);
      expect(contrast(theme[`strong${name}`])).toBeGreaterThan(contrast(theme[hue]));
      expect(contrast(theme[hue])).toBeGreaterThan(contrast(theme[`subtle${name}`]));
    }
    expect(contrast(theme.gray)).toBeGreaterThan(contrast(theme.railFade));
    expect(contrast(theme.railFade)).toBeGreaterThan(contrast(theme.subtleGray));
    expect(contrast(theme.elevatedSurface)).toBeGreaterThan(contrast(theme.surface));
    expect(contrast(theme.surface)).toBeGreaterThan(1);
  },
);
it("preserves each reference palette including cursor and selection colors", () => {
  expect(createTheme()).toMatchObject(ghosttyDark);
  for (const palette of [ghosttyDark, tangoLight]) {
    expect(createTheme({ background: palette.background })).toMatchObject(palette);
  }
});
it("uses the more legible text polarity for tinted backgrounds and allows overrides", () => {
  expect(createTheme({ background: "#002b36" }).selectionBackground).toBe(
    ghosttyDark.selectionBackground,
  );
  expect(createTheme({ background: "#fdf6e3" }).selectionBackground).toBe(
    tangoLight.selectionBackground,
  );
  expect(createTheme({ background: "#fdf6e3", palette: ghosttyDark }).selectionBackground).toBe(
    ghosttyDark.selectionBackground,
  );
});
it("rejects malformed colors", () => {
  expect(() => createTheme({ background: "white" })).toThrow(TypeError);
});

it("derives both strengths from the normal accent", () => {
  const theme = createTheme({ palette: { ...ghosttyDark, blue: ghosttyDark.green } });
  expect(theme.strongBlue).toBe(theme.strongGreen);
  expect(theme.subtleBlue).toBe(theme.subtleGreen);
});
