import { expect, it } from "vite-plus/test";
import { terminalBackground } from "./interactive.ts";

it("prefers explicit backgrounds and falls back to a terminal hint or the default palette", () => {
  expect(terminalBackground({ HACKSH_BACKGROUND: "#fdf6e3", COLORFGBG: "15;0" })).toBe("#fdf6e3");
  expect(terminalBackground({ HACKSH_BACKGROUND: "invalid", COLORFGBG: "0;15" })).toBe("#ffffff");
  expect(terminalBackground({ COLORFGBG: "0;default;7" })).toBe("#ffffff");
  expect(terminalBackground({ COLORFGBG: "15;0" })).toBeUndefined();
  expect(terminalBackground({})).toBeUndefined();
});
