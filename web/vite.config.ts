import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Production: the Sprite's server.mjs serves ../dist same-origin at /,
// so the app calls relative /api paths. In local dev the live Sprite API
// has no CORS headers, so Vite proxies /api, /health and /ready to it.
// Override the proxy target or the client base with env vars if needed:
//   VITE_API_BASE=https://…  (client calls that origin directly)
//   API_PROXY_TARGET=https://… (dev proxy destination)
const target = process.env.API_PROXY_TARGET || 'https://37-midnights-cakzr.sprites.app';

export default defineConfig({
  plugins: [react()],
  build: {
    outDir: '../dist',
    emptyOutDir: true,
    assetsDir: 'assets',
  },
  server: {
    proxy: {
      '/api': { target, changeOrigin: true },
      '/health': { target, changeOrigin: true },
      '/ready': { target, changeOrigin: true },
    },
  },
  preview: {
    proxy: {
      '/api': { target, changeOrigin: true },
      '/health': { target, changeOrigin: true },
      '/ready': { target, changeOrigin: true },
    },
  },
});
