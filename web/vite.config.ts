import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const api = process.env.EARSHOT_API ?? "http://localhost:8080";

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: {
      "/api": api,
      "/twilio": api,
      "/ws": { target: api.replace(/^http/, "ws"), ws: true },
    },
  },
  build: {
    chunkSizeWarningLimit: 1200,
    rollupOptions: {
      output: {
        manualChunks: (id) => (id.includes("three") || id.includes("@react-three") ? "three" : undefined),
      },
    },
  },
});
