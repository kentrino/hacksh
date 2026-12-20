# @hacksh/theme

Generate terminal colors with `createTheme({ background: "#ffffff" })`.
Without a background, the default is Ghostty Default Style Dark. A supplied
background selects Ghostty Default Style Dark when white text has higher
contrast, or Builtin Tango Light when black text does. An explicit `palette`
overrides this choice. Use six-digit hex colors.

At each reference background the original ANSI colors are preserved. On other
backgrounds the normal colors adapt in OKLCH. Both `subtle` and `strong` are generated
from the normal hue and the terminal background.

Each hue has three strengths, for example `subtleBlue`, `blue` and `strongBlue`.
Strength describes contrast against the background. On white, a stronger color
is darker. Reserve subtle colors for decoration. Use `surface` for command
output and `elevatedSurface` for input. The package has no React or Ink dependency.

Run `pnpm --filter @hacksh/theme preview` in a truecolor terminal. Use the
left and right arrows to switch backgrounds and **q** to quit.
