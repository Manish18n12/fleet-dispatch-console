import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// The browser talks only to this server; it forwards API and WebSocket calls to the backend,
// so there is no CORS setup and the backend URL is not baked into the bundle.
const backend = process.env.BACKEND_URL ?? "http://localhost:8000";
const proxy = {
  "/api": backend,
  "/health": backend,
  "/ws": { target: backend, ws: true },
};

export default defineConfig({
  plugins: [react()],
  server: { host: true, port: 5173, proxy },
  preview: { host: true, port: 5173, proxy },
});
