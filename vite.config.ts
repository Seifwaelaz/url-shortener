import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

/**
 * Builds the SPA into public/assets with *fixed* entry names (app.js / app.css).
 * Fastify's HTML shell references them with a ?v=<commit> cache buster, so there's
 * no generated index.html to keep in sync. On Vercel, public/** is served by the CDN.
 */
export default defineConfig({
  root: "web",
  plugins: [react(), tailwindcss()],
  build: {
    outDir: "../public/assets",
    emptyOutDir: true,
    sourcemap: false,
    rolldownOptions: {
      input: "web/src/main.tsx",
      output: {
        entryFileNames: "app.js",
        chunkFileNames: "chunks/[name]-[hash].js",
        assetFileNames: (asset) =>
          asset.names.some((n) => n.endsWith(".css")) ? "app.css" : "files/[name]-[hash][extname]",
      },
    },
  },
});
