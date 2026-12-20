import { Text } from "ink";
import { createElement, type ReactElement, type ReactNode } from "react";
export namespace JSX {
  export type Element = ReactElement;
  export interface IntrinsicElements {
    row: { children: ReactNode[] };
    text: { tone?: string; children: string };
  }
}
export function jsx(_: "text", { tone, children }: JSX.IntrinsicElements["text"]) {
  return createElement(
    Text,
    tone === "fatal" ? { backgroundColor: "red", color: "white", bold: true } : { color: tone },
    children,
  );
}
export function jsxs(_: "row", { children }: JSX.IntrinsicElements["row"]) {
  return createElement(Text, null, ...children);
}
