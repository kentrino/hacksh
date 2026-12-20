import {
  clampChroma,
  formatHex,
  modeLrgb,
  modeOklch,
  modeRgb,
  useMode,
  wcagContrast,
} from "culori/fn";

import { ghosttyDark, tangoLight, type Palette } from "./palettes.ts";

export { ghosttyDark, tangoLight, type Palette };

useMode(modeRgb);
useMode(modeLrgb);
const oklch = useMode(modeOklch);

export const hues = ["red", "green", "yellow", "blue", "magenta", "cyan", "gray"] as const;
type Hue = (typeof hues)[number];
type Token =
  | Hue
  | `${"subtle" | "strong"}${Capitalize<Hue>}`
  | keyof Palette
  | "surface"
  | "elevatedSurface"
  | "logText"
  | "railFade";
export type Theme = Readonly<Record<Token, string>>;

export function createTheme({
  palette: override,
  background = override?.background ?? ghosttyDark.background,
}: {
  palette?: Palette;
  background?: string;
} = {}): Theme {
  for (const color of [background, ...Object.values(override ?? {})]) {
    if (!/^#[a-f\d]{6}$/iu.test(color)) throw new TypeError("Expected a #RRGGBB color");
  }
  const base = oklch(background)!;
  const end = wcagContrast(background, "#ffffff") > wcagContrast(background, "#000000") ? 1 : 0;
  const limit = wcagContrast(background, end ? "#ffffff" : "#000000");
  const palette = override ?? (end ? ghosttyDark : tangoLight);
  const reference = background.toLowerCase() === palette.background.toLowerCase();

  // Move toward the higher-contrast endpoint. Reduce chroma only when the
  // requested hue and lightness cannot be displayed in sRGB.
  function tone(source: string, ratio: number, saturation = 1) {
    const swatch = oklch(source)!;
    let low = 0,
      high = 1;
    let result = end ? "#ffffff" : "#000000";
    for (let i = 0; i < 12; i++) {
      const t = (low + high) / 2;
      const color = formatHex(
        clampChroma(
          {
            ...swatch,
            l: base.l + (end - base.l) * t,
            c: swatch.c * saturation,
          },
          "oklch",
        ),
      )!;
      if (wcagContrast(background, color) >= ratio) {
        high = t;
        result = color;
      } else low = t;
    }
    return result;
  }

  function adapt(source: string, ceiling = limit) {
    return reference
      ? source
      : tone(source, Math.min(ceiling, wcagContrast(palette.background, source)));
  }

  const theme = {
    ...palette,
    background,
    foreground: adapt(palette.foreground),
    surface: tone(background, 1.09),
    elevatedSurface: tone(background, 1.22),
    logText: tone(palette.white, Math.min(limit, 6.5)),
    railFade: tone(palette.white, 2.1),
    gray: tone(palette.white, 4.5),
    subtleGray: tone(palette.white, 1.55),
    strongGray: tone(palette.white, Math.min(limit, 8.5)),
  } as Record<Token, string>;
  for (const hue of hues) {
    if (hue === "gray") continue;
    const name = (hue[0]!.toUpperCase() + hue.slice(1)) as Capitalize<typeof hue>;
    const source = palette[hue];
    // Keep room for emphasis even when the background is mid-gray.
    const normal = adapt(source, limit / 1.15);
    const ratio = wcagContrast(background, normal);
    const target = Math.min(limit, Math.max(4.5, ratio * 1.15));
    theme[hue] = normal;
    theme[`strong${name}`] = tone(source, target);
    theme[`subtle${name}`] = tone(source, ratio * 0.6, 0.55);
  }
  return theme;
}
