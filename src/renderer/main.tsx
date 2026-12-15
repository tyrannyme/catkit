import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "@/app.tsx";
import "@/index.css";
import "@/components/ui/controls.css";
import "@/components/ui/dialogs.css";

const rootElement = document.getElementById("root");

if (!rootElement) {
  throw new Error("root element is missing");
}

createRoot(rootElement).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
