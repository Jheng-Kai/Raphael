import { defineConfig } from "vite";
import process from "node:process";
import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

const host = process.env.TAURI_DEV_HOST;

export default defineConfig(() => ({
  clearScreen: false,
  plugins: [{
    name: "local-pdf-resources",
    apply: "build",
    buildStart() {
      const root = resolve(import.meta.dirname, "node_modules/pdfjs-dist");
      for (const folder of ["cmaps", "standard_fonts", "wasm", "iccs"]) {
        const dir = resolve(root, folder);
        for (const file of readdirSync(dir)) {
          if (file.includes("quickjs")) continue;
          this.emitFile({ type: "asset", fileName: `pdf/${folder}/${file}`, source: readFileSync(resolve(dir, file)) });
        }
      }
    },
  }],
  server: {
    port: 1420,
    strictPort: true,
    host: host || false,
    hmr: host
      ? {
          protocol: "ws",
          host,
          port: 1421,
        }
      : undefined,
    watch: {
      ignored: ["**/src-tauri/**"],
    },
  },
  build: {
    rolldownOptions: {
      input: {
        main: resolve(import.meta.dirname, "index.html"),
        overlay: resolve(import.meta.dirname, "overlay.html"),
        learned: resolve(import.meta.dirname, "learned.html"),
        "permission-guide": resolve(import.meta.dirname, "permission-guide.html"),
      },
    },
  },
}));
