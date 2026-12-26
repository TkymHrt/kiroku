// The local asset CSP blocks Vite's inline React Refresh bootstrap.
import "@vitejs/plugin-react/preamble";
import { createRoot } from "react-dom/client";
import App from "./App";
import "./styles.css";

createRoot(document.getElementById("root")!).render(<App />);
