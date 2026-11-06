import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { VitePWA } from "vite-plugin-pwa";

// host must be explicit 127.0.0.1 — IPv6-only binding breaks the CF tunnel on this box.
export default defineConfig({
  plugins: [
    react(),
    VitePWA({
      // "prompt" + injectRegister:null keeps the plugin's register helper out of
      // the build (it reloads EVERY open tab on activation). The worker itself is
      // configured to skipWaiting + clientsClaim below, so a new build installs
      // and takes over at once; src/pwa.ts then decides when a tab reloads
      // (boot / foreground / idle / hidden — never mid-edit).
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
        // Auto-update on open: the new worker activates without a prompt and
        // claims open clients, so the next load/navigation runs the new bundle.
        // The single-bundle build keeps an old tab safe (no chunk 404s) until
        // src/pwa.ts reloads it at boot, on foreground, or when idle.
        skipWaiting: true,
        clientsClaim: true,
        cleanupOutdatedCaches: true,
        globPatterns: ["**/*.{js,css,html,svg,png,ico,woff2}"],
        navigateFallback: "index.html",
        // /api/* must never get the SPA fallback: attachment files opened as a
        // top-level document (window.open of .../file?inline=1) are navigations,
        // and serving index.html there boots the app at the API URL — it then
        // redirects to Cockpit instead of showing the file. Denylist sends those
        // to the network, where Hono serves the real bytes.
        navigateFallbackDenylist: [/^\/api\//],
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
