import { useCallback, useEffect, useState } from "react";

export type Theme = "dark" | "light";
const themeKey = "catkit.theme";

function storedTheme(): Theme {
  try {
    return localStorage.getItem(themeKey) === "light" ? "light" : "dark";
  } catch {
    return "dark";
  }
}

/** Spectrum's dark set by default; light is a setting kept in browser storage. */
export function useTheme(): [Theme, (theme: Theme) => void] {
  const [theme, setTheme] = useState(storedTheme);
  useEffect(() => {
    document.documentElement.classList.toggle("theme-light", theme === "light");
  }, [theme]);
  const choose = useCallback((next: Theme) => {
    setTheme(next);
    try {
      localStorage.setItem(themeKey, next);
    } catch {
      /* The theme lasts for this session only. */
    }
  }, []);
  return [theme, choose];
}
