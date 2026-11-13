import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { initTheme } from "./lib/theme";
import { reloadForUpdate } from "./lib/updates";
import "./styles/index.css";

initTheme();

// A page file that vanished in a new release: reload once and carry on with the new site.
window.addEventListener("vite:preloadError", (event) => { if (reloadForUpdate()) event.preventDefault(); });

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
