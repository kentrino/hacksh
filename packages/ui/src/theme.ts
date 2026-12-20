import { createContext, createElement, useContext, type ReactNode } from "react";
import { createTheme, type Theme } from "@hacksh/theme";

const ThemeContext = createContext(createTheme());

export function ThemeProvider({ theme, children }: { theme: Theme; children?: ReactNode }) {
  return createElement(ThemeContext.Provider, { value: theme }, children);
}

export function useTheme() {
  return useContext(ThemeContext);
}
