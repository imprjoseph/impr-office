import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import { startOfflineCache } from "./update";
import "./styles.css";

createRoot(document.getElementById("root")!).render(<StrictMode><App /></StrictMode>);
startOfflineCache();
