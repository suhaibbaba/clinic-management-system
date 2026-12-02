/// <reference types="vitest/config" />
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath, URL } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, type Connect, type Plugin } from "vite";
import { VitePWA } from "vite-plugin-pwa";
import { apiProxy } from "./vite/dev-proxy.ts";

const sharedSrc = fileURLToPath(new URL("../../packages/shared/src/index.ts", import.meta.url));
const sharedSrcDir = fileURLToPath(new URL("../../packages/shared/src", import.meta.url));
const imageSrc = fileURLToPath(new URL("../../packages/image/src/index.ts", import.meta.url));
const imageSrcDir = fileURLToPath(new URL("../../packages/image/src", import.meta.url));
const uiSrc = fileURLToPath(new URL("../../packages/ui/src/index.ts", import.meta.url));
const uiSrcDir = fileURLToPath(new URL("../../packages/ui/src", import.meta.url));
const appSrc = fileURLToPath(new URL("./src", import.meta.url));

const usePolling = process.env["CHOKIDAR_USEPOLLING"] === "true";

function bookingEntry(): Plugin {
  const rewrite = (server: { middlewares: Connect.Server }): void => {
    server.middlewares.use((request, _response, next) => {
      const path = (request.url ?? "").split("?")[0] ?? "";

      if (/^\/book(\/|$)|^\/booking\/manage(\/|$)/.test(path)) {
        request.url = "/booking.html";
      } else if (/^\/site(\/|$)/.test(path)) {
        request.url = "/site.html";
      } else if (/^\/vendor(\/|$)/.test(path)) {
        request.url = "/vendor.html";
      }

      next();
    });
  };

  return {
    name: "clinic-booking-entry",
    configureServer: rewrite,
    configurePreviewServer: rewrite,
  };
}

function storagePreconnect(): Plugin {
  return {
    name: "clinic-storage-preconnect",
    transformIndexHtml() {
      const origin = process.env["VITE_STORAGE_ORIGIN"];

      return origin
        ? [
            {
              tag: "link",
              attrs: { rel: "preconnect", href: origin, crossorigin: "" },
              injectTo: "head" as const,
            },
            {
              tag: "link",
              attrs: { rel: "dns-prefetch", href: origin },
              injectTo: "head" as const,
            },
          ]
        : [];
    },
  };
}

function pwa(): Plugin[] {
  return VitePWA({
    manifest: false,
    registerType: "autoUpdate",
    injectRegister: null,
    workbox: {
      skipWaiting: true,
      clientsClaim: true,
      globPatterns: ["**/*.{js,css,html,woff2,svg,ico,png}"],
      navigateFallback: "/index.html",
      navigateFallbackDenylist: [
        /^\/api\//,
        /^\/book(\/|$)/,
        /^\/booking\/manage(\/|$)/,
        /^\/site(\/|$)/,
        /^\/vendor(\/|$)/,
      ],
      runtimeCaching: [],
      cleanupOutdatedCaches: true,
    },
    devOptions: { enabled: false },
  });
}

function appVersion(): string {
  const passedIn = process.env["VITE_APP_VERSION"];

  if (passedIn) {
    return passedIn;
  }

  try {
    const manifest = fileURLToPath(new URL("../../package.json", import.meta.url));
    const { version } = JSON.parse(readFileSync(manifest, "utf8")) as { version: string };
    const [major, minor] = version.split(".");
    const count = execFileSync("git", ["rev-list", "--count", "HEAD"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();

    return `${major}.${minor}.${count}`;
  } catch {
    return "0.0.0-dev";
  }
}

export default defineConfig({
  define: {
    __APP_VERSION__: JSON.stringify(appVersion()),
  },
  plugins: [react(), tailwindcss(), bookingEntry(), storagePreconnect(), pwa()],
  resolve: {
    alias: [
      { find: "@web", replacement: appSrc },
      { find: "@shared", replacement: sharedSrcDir },
      { find: "@test", replacement: fileURLToPath(new URL("./test", import.meta.url)) },
      { find: "@web-vite", replacement: fileURLToPath(new URL("./vite", import.meta.url)) },
      { find: "@clinic/shared", replacement: sharedSrc },
      { find: /^@clinic\/ui$/, replacement: uiSrc },
      { find: /^@clinic\/ui\//, replacement: `${uiSrcDir}/` },
      { find: "@ui", replacement: uiSrcDir },
      { find: /^@clinic\/image$/, replacement: imageSrc },
      { find: "@image", replacement: imageSrcDir },
    ],
  },
  optimizeDeps: {
    entries: ["src/**/*.{ts,tsx}"],
  },
  server: {
    host: true,
    port: 5173,
    watch: { usePolling, interval: 300 },
    proxy: apiProxy(),
  },

  preview: {
    host: true,
    port: 4173,
    proxy: apiProxy(),
  },
  build: {
    outDir: "dist",
    sourcemap: true,
    rollupOptions: {
      input: {
        index: fileURLToPath(new URL("./index.html", import.meta.url)),
        booking: fileURLToPath(new URL("./booking.html", import.meta.url)),
        site: fileURLToPath(new URL("./site.html", import.meta.url)),
        vendor: fileURLToPath(new URL("./vendor.html", import.meta.url)),
      },
      treeshake: {
        moduleSideEffects: (id) => !id.includes(sharedSrcDir),
      },
    },
  },
  test: {
    projects: [
      {
        extends: true,
        test: {
          name: "app",
          environment: "jsdom",
          globals: true,
          setupFiles: ["./test/setup.ts"],
          include: ["test/**/*.test.{ts,tsx}"],
          exclude: ["test/vite/**"],
          css: false,
        },
      },
      {
        extends: true,
        test: {
          name: "dev-proxy",
          environment: "node",
          globals: true,
          include: ["test/vite/**/*.test.ts"],
        },
      },
    ],
  },
});
