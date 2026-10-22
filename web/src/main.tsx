import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import { initServiceWorker } from "./pwa";
import "./index.css";

initServiceWorker();

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
