import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

const coiHeaders = {
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Embedder-Policy": "require-corp",
  "Cross-Origin-Resource-Policy": "cross-origin",
};

export default defineConfig({
  base: process.env.VITE_BASE_PATH || "./",
  plugins: [react()],
  optimizeDeps: {
    exclude: ["unkernel"],
    include: [
      "@codingame/monaco-vscode-api",
      "@codingame/monaco-vscode-api/extensions",
      "vscode/localExtensionHost",
    ],
  },
  resolve: {
    dedupe: ["vscode"],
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
    target: "esnext",
    sourcemap: false,
  },
});
