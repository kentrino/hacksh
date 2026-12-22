const shades = " .░▒▓█";
const violet = [0, 54, 91, 129, 171, 213];
const cyan = [0, 24, 31, 38, 45, 87];
const green = [0, 22, 28, 35, 42, 120];

const colors = {
  "Jade & indigo": [violet, cyan, green],
  "Rose & amber": [
    [0, 53, 89, 125, 161, 205],
    [0, 52, 88, 160, 203, 217],
    [0, 58, 94, 172, 214, 229],
  ],
  "Glacier blue": [
    [0, 17, 19, 26, 63, 111],
    [0, 18, 25, 32, 75, 159],
    [0, 23, 30, 44, 87, 195],
  ],
} as const;
export type Palette = keyof typeof colors;
export const palettes = Object.keys(colors) as Palette[];

export function aurora(
  edges: readonly number[],
  color: boolean,
  palette: Palette = "Jade & indigo",
  width = 64,
): string {
  const [upper, left, right] = colors[palette];
  return Array.from({ length: 15 }, (_, y) => {
    let row = "";
    let previous = 0;
    for (let x = 0; x < width; x++) {
      const edge = edges[Math.floor((x * edges.length) / width)]!;
      const distance = edge - y;
      const envelope = Math.sin((Math.PI * x) / Math.max(1, width - 1));
      const rays = 0.65 + 0.35 * Math.cos(x * 0.9 + Math.sin(x / 4));
      const glow = envelope * rays * Math.exp(-Math.abs(distance) / (distance > 0 ? 4 : 1.5));
      const level = Math.round(5 * glow);
      const ramp = distance > 3 ? upper : x < width * 0.45 ? left : right;
      const star = level === 0 && (17 * x * y + 137 * x + 113 * y) % 107 === 3;
      const ink = star ? 153 : ramp[level]!;
      if (color && ink !== previous) row += ink ? `\x1b[38;5;${ink}m` : "\x1b[39m";
      row += star ? "·" : shades.charAt(level);
      previous = ink;
    }
    return row.trimEnd() + (color && previous ? "\x1b[39m" : "");
  }).join("\n");
}
