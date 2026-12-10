import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import "./index.css";
import "./lib/hljs-theme.css";
import "@fontsource-variable/jetbrains-mono/wght.css";

import { CUSTOM_CHROME, IS_DESKTOP, IS_LINUX, OVERLAY_TITLEBAR } from "./lib/platform";

// On macOS the window is transparent and the sidebar shows the system's sidebar material.
if (OVERLAY_TITLEBAR) document.documentElement.classList.add("fp-vibrancy");
if (CUSTOM_CHROME) document.documentElement.classList.add("fp-custom-chrome");
if (IS_LINUX && IS_DESKTOP) document.documentElement.classList.add("fp-no-blur");

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
