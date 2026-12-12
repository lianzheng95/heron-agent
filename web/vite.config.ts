import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

const root = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  root,
  resolve: {
    preserveSymlinks: true,
  },
  plugins: [react()],
  server: {
    // Overridable so a QA instance can run beside a developer's own server
    // without fighting over 5173/8787.
    port: Number(process.env.WEB_PORT || 5173),
    host: "127.0.0.1",
    strictPort: true,
    proxy: {
      "/api": process.env.API_PROXY || "http://127.0.0.1:8787",
    },
  },
  build: {
    outDir: path.resolve(root, "../dist/web"),
    emptyOutDir: true,
  },
});
