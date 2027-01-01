import { createRoot } from "react-dom/client";
import { App } from "./App";
import "./styles.css";

const light = matchMedia("(prefers-color-scheme: light)");
const setTheme = () =>
  (document.documentElement.dataset.theme = light.matches
    ? "paper"
    : "night");
light.addEventListener("change", setTheme);
setTheme();

createRoot(document.getElementById("root")!).render(<App />);
