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
  clearScreen: false,
  root: path.resolve(import.meta.dirname, "web"),
  plugins: [react(), tailwindcss()],
  build: {
    outDir: path.resolve(import.meta.dirname, "dist/web"),
    emptyOutDir: true,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (!id.includes("node_modules")) return;
          if (id.includes("pdfjs-dist")) return "vendor-pdfjs";
          if (id.includes("@codemirror") || id.includes("codemirror") || id.includes("@lezer")) {
            return "vendor-codemirror";
          }
          if (id.includes("katex")) return "vendor-katex";
          if (id.includes("react-dom") || id.includes("/react/")) return "vendor-react";
        },
      },
    },
  },
  server: {
    host: "127.0.0.1",
    port: Number.isFinite(webPort) && webPort > 0 ? webPort : 5173,
    strictPort: true,
    watch: {
      ignored: ["**/src-tauri/**"],
    },
    proxy: {
      "/api": {
        target: `http://127.0.0.1:${Number.isFinite(apiPort) && apiPort > 0 ? apiPort : 3001}`,
        changeOrigin: true,
      },
    },
  },
});
