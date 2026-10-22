import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { VitePWA } from "vite-plugin-pwa";

// host must be explicit 127.0.0.1 — IPv6-only binding breaks the CF tunnel on this box.
export default defineConfig({
  plugins: [
    react(),
    VitePWA({
      // "prompt": a new worker waits until the user accepts in a tab. Do NOT use
      // "autoUpdate" here — it forces skipWaiting + clientsClaim and its register
      // helper reloads every open tab on activation (multi-tab violation).
      registerType: "prompt",
      // Registration is owned by src/pwa.ts so that only the tab that accepts an
      // update reloads; the plugin must not inject its own register script.
      injectRegister: null,
      includeAssets: ["favicon.svg", "apple-touch-icon.png"],
      manifest: {
        name: "Project Crescent",
        short_name: "Project Crescent",
        description: "Self-hosted AI-agent mission control",
        theme_color: "#0a0e1a",
        background_color: "#0a0e1a",
        display: "standalone",
        orientation: "any",
        start_url: "/",
        scope: "/",
        icons: [
          { src: "/pwa-192x192.png", sizes: "192x192", type: "image/png" },
          { src: "/pwa-512x512.png", sizes: "512x512", type: "image/png" },
          {
            src: "/pwa-512x512-maskable.png",
            sizes: "512x512",
            type: "image/png",
            purpose: "maskable",
          },
        ],
      },
      workbox: {
        globPatterns: ["**/*.{js,css,html,svg,png,ico,woff2}"],
        navigateFallback: "index.html",
        runtimeCaching: [
          {
            // API is never cached — auth/scope decisions must be live.
            urlPattern: ({ url }) => url.pathname.startsWith("/api/"),
            handler: "NetworkOnly",
          },
        ],
      },
    }),
  ],
  server: {
    host: "127.0.0.1",
    port: 5180,
    strictPort: true,
    proxy: {
      "/api": {
        target: "http://127.0.0.1:4300",
        changeOrigin: false,
      },
    },
  },
  build: {
    outDir: "dist",
    sourcemap: false,
  },
});
