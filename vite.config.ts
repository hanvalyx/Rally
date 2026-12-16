import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { themeColorFallbacks } from './scripts/lib/themeColorFallbacks.ts';

export default defineConfig(({ mode }) => {
  // Same sources as the API server: exported variables win over the project-root .env.
  const env = loadEnv(mode, process.cwd(), '');
  const apiTarget = env.API_TARGET || `http://localhost:${env.PORT || 3000}`;

  return {
    root: 'client',
    // themeColorFallbacks: browsers without color-mix() get each theme's own static colour for
    // opacity-modifier utilities (bg-stage-800/85…), not just the Classic one. Build only.
    plugins: [react(), tailwindcss(), themeColorFallbacks()],
    server: {
      host: true, // expose on LAN so phones can join during local events
      port: 5173,
      proxy: {
        '/api': { target: apiTarget, changeOrigin: false },
        '/media': { target: apiTarget, changeOrigin: false },
        '/socket.io': { target: apiTarget, ws: true, changeOrigin: false },
      },
    },
    build: {
      outDir: '../dist/client',
      emptyOutDir: true,
    },
  };
});
