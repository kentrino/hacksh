import { stripVTControlCharacters } from "node:util";
import { expect, it } from "vite-plus/test";
import { aurora, palettes } from "./aurora.ts";

const expectedHeight = 15;
const edges = Array.from({ length: 32 }, (_, i) => 8 + Math.sin(i));

it.each([17, 64])("fits a %i-column terminal without color escapes", (width) => {
  const art = aurora(edges, false, "Jade & indigo", width);
  expect(art).toBe(stripVTControlCharacters(art));
  expect(art).toMatch(/[▓█]/u);
  const rows = art.split("\n");
  expect(rows).toHaveLength(expectedHeight);
  for (const row of rows) expect(row.length).toBeLessThanOrEqual(width);
});

it("changes color ramps without changing the sampled shape", () => {
  const mono = aurora(edges, false);
  const variants = palettes.map((palette) => aurora(edges, true, palette));
  expect(new Set(variants).size).toBe(palettes.length);
  for (const art of variants)
    expect(
      stripVTControlCharacters(art)
        .split("\n")
        .map((line) => line.trimEnd())
        .join("\n"),
    ).toBe(mono);
});
