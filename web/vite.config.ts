import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

const coiHeaders = {
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Embedder-Policy": "require-corp",
};

export default defineConfig({
  base: process.env.VITE_BASE_PATH || "./",
  plugins: [react()],
  optimizeDeps: {
    exclude: ["unkernel"],
  },
  worker: {
    format: "es",
  },
  server: {
    headers: coiHeaders,
  },
  preview: {
    headers: coiHeaders,
  },
  build: {
    target: "es2022",
    sourcemap: false,
  },
});
