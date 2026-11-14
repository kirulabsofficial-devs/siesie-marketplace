import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { IconContext } from "@phosphor-icons/react";
import { App } from "./App";
import { initTheme } from "./lib/theme";
import { reloadForUpdate } from "./lib/updates";
import "./styles/index.css";

initTheme();

// A page file that vanished in a new release: reload once and carry on with the new site.
window.addEventListener("vite:preloadError", (event) => { if (reloadForUpdate()) event.preventDefault(); });

/*
 * Phosphor defaults for every interface icon: 24px unless sized, regular weight, and
 * hidden from screen readers. Icons always sit beside words or inside a labelled control,
 * so they never carry meaning on their own.
 */
const ICONS = { size: 24, weight: "regular", "aria-hidden": true } as const;

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <IconContext.Provider value={ICONS}>
      <App />
    </IconContext.Provider>
  </StrictMode>,
);
