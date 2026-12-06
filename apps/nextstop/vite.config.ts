import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { defineConfig, type Plugin } from "vite";
import { widgetLayout, widgetManifest } from "./widget.config";

/** dist/widget/{manifest,layout}.json: the Even Hub dashboard card (widget.config.ts). */
function evenWidget(): Plugin {
  return {
    name: "nextstop-even-widget",
    apply: "build",
    writeBundle(options) {
      const dir = join(options.dir ?? "dist", "widget");
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "manifest.json"), JSON.stringify(widgetManifest(), null, 2));
      writeFileSync(join(dir, "layout.json"), JSON.stringify(widgetLayout(), null, 2));
    },
  };
}

export default defineConfig({
  server: { host: "127.0.0.1", port: 5201 },
  build: { target: "es2022", outDir: "dist" },
  plugins: [evenWidget()],
});
