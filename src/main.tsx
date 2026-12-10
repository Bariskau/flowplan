import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import "./index.css";
import "./lib/hljs-theme.css";

import { OVERLAY_TITLEBAR } from "./lib/platform";

document.documentElement.classList.add("dark");
// On macOS the window is transparent and the sidebar shows the system's sidebar material.
if (OVERLAY_TITLEBAR) document.documentElement.classList.add("fp-vibrancy");

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
