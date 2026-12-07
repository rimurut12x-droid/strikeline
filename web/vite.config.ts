import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  base: "./", // relative asset paths: works on GitHub Pages under /strikeline/
  define: { "process.env": {} },
  resolve: { alias: { buffer: "buffer/" } },
  build: { outDir: "dist", emptyOutDir: true, chunkSizeWarningLimit: 4000 },
  server: { port: 5188 },
});
