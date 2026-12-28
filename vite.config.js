import { defineConfig } from "vite";
import { VitePWA } from "vite-plugin-pwa";
import { readFileSync } from "node:fs";

export default defineConfig({
  base: process.env.BASE_PATH || "/finland-offline-map/",
  worker: { format: "es" },
  plugins: [
    {
      name: "routing-licenses",
      generateBundle() {
        for (const name of ["LICENSE", "THIRD_PARTY_NOTICES.md"]) {
          this.emitFile({
            type: "asset", fileName: `licenses/valhalla-${name}.txt`,
            source: readFileSync(`node_modules/@adret-maps/valhalla-wasm/${name}`, "utf8")
          });
        }
      }
    },
    VitePWA({
      registerType: "autoUpdate",
      includeManifestIcons: false,
      manifest: {
        name: "Finland Offline Map",
        short_name: "Finland Map",
        description: "A downloadable offline map of Finland.",
        theme_color: "#123c52",
        background_color: "#e6f2e9",
        display: "standalone",
        start_url: "./",
        scope: "./",
        icons: [
          { src: "icon-192.png", sizes: "192x192", type: "image/png" },
          { src: "icon-512.png", sizes: "512x512", type: "image/png" }
        ]
      },
      workbox: {
        globPatterns: ["**/*.{html,js,css,svg,json,png,zip,wasm,txt}"],
        maximumFileSizeToCacheInBytes: 10 * 1024 * 1024,
        dontCacheBustURLsMatching: /-[A-Za-z0-9_-]{8}\./,
        cleanupOutdatedCaches: true
      }
    })
  ]
});
