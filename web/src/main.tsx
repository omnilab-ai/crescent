import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import { initLocaleDocument } from "./i18n";
import { initServiceWorker } from "./pwa";
import "./index.css";

// Resolve the locale (cached account preference -> browser -> English) and set
// <html lang/dir> BEFORE the first render, so the first paint is already in the
// right language and script direction (ar is RTL).
initLocaleDocument();

initServiceWorker();

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
