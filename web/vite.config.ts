import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
// @ts-expect-error plain JS module shared with the standalone server
import { apiMiddleware } from '@atv/server';

export default defineConfig({
  // relative asset paths, so the same build also loads from a custom scheme under Electron
  base: './',
  plugins: [
    react(),
    {
      name: 'atv-api',
      configureServer(server) {
        server.middlewares.use(apiMiddleware);
      },
      configurePreviewServer(server) {
        server.middlewares.use(apiMiddleware);
      },
    },
  ],
  server: { host: '127.0.0.1', port: 4325 },
  preview: { host: '127.0.0.1', port: 4325 },
});
