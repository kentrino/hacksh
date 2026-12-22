import type { PlainPrinterOptions, Printer } from "@hacksh/plain-printer";
import type { UI } from "./ui.ts";

/** Only built-in UIs can be rebound to new streams. External UIs own their resources. */
export type Rendering =
  | { kind: "plain"; options: PlainPrinterOptions }
  | { kind: "live" }
  | { kind: "custom"; printer: Printer };

const bindings = new WeakMap<UI, Rendering>();

export function registerUI<T extends UI>(ui: T, rendering: Rendering): T {
  bindings.set(ui, rendering);
  return ui;
}

export function renderingOf(ui: UI | undefined) {
  return ui === undefined ? undefined : bindings.get(ui);
}
