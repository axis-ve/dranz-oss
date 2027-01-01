import { useEffect, useState } from "react";

export type Theme = "system" | "night" | "paper";

const light = matchMedia("(prefers-color-scheme: light)");

function show(theme: Theme) {
  document.documentElement.dataset.theme =
    theme === "system" ? (light.matches ? "paper" : "night") : theme;
}

/** The chosen look, kept for the next visit. */
export function useTheme() {
  const [theme, setTheme] = useState(
    () => (localStorage.getItem("theme") as Theme | null) ?? "system",
  );
  useEffect(() => {
    localStorage.setItem("theme", theme);
    const update = () => show(theme);
    update();
    light.addEventListener("change", update);
    return () => light.removeEventListener("change", update);
  }, [theme]);
  return { theme, setTheme };
}
