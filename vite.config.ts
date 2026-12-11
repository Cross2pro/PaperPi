import path from "node:path";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

const webPort = Number(
  process.env.PAPERPI_VITE_PORT || process.env.PAPERPI_DEV_WEB_PORT || 5173,
);
const apiPort = Number(
  process.env.PAPERPI_API_PORT || process.env.PORT || 3001,
);

export default defineConfig({
  root: path.resolve(import.meta.dirname, "web"),
  plugins: [react(), tailwindcss()],
  build: {
    outDir: path.resolve(import.meta.dirname, "dist/web"),
    emptyOutDir: true,
  },
  server: {
    host: "127.0.0.1",
    port: Number.isFinite(webPort) && webPort > 0 ? webPort : 5173,
    strictPort: true,
    proxy: {
      "/api": {
        target: `http://127.0.0.1:${Number.isFinite(apiPort) && apiPort > 0 ? apiPort : 3001}`,
        changeOrigin: true,
      },
    },
  },
});
