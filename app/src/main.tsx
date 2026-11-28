import React from "react";
import ReactDOM from "react-dom/client";
import { App } from "./App";
import { ErrorBoundary } from "./ui/ErrorBoundary";
import { NotificationHost } from "./ui/NotificationHost";
import "@fontsource-variable/inter";
import "@fontsource/ibm-plex-mono/400.css";
import "@fontsource/ibm-plex-mono/500.css";
import "./app.css";
import "./agent/harness.css";
import "./stateCheck/stateCheck.css";

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <ErrorBoundary name="OpenNetOps" scope="window">
      <App />
    </ErrorBoundary>
    <NotificationHost />
  </React.StrictMode>,
);
