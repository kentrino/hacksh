import { styleText } from "node:util";
export namespace JSX {
  export type Element = string;
  export interface IntrinsicElements {
    row: { children: (string | undefined)[] };
    text: { tone?: string; children: string };
  }
}
export function jsx(_: "text", { tone, children }: JSX.IntrinsicElements["text"]) {
  if (!tone) return children;
  return styleText(
    tone === "fatal" ? ["bgRed", "white", "bold"] : (tone as Parameters<typeof styleText>[0]),
    children,
    { validateStream: false },
  );
}
export function jsxs(_: "row", { children }: JSX.IntrinsicElements["row"]) {
  return children.join("");
}
