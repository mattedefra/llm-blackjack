import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Dev: Vite on :5173 proxies the game WebSocket to the game server on :3017.
// WEB_PORT and GAME_PORT move them, e.g. to run a second copy alongside.
const webPort = Number(process.env.WEB_PORT ?? 5173);
const gamePort = Number(process.env.GAME_PORT ?? 3017);
export default defineConfig({
  root: import.meta.dirname,
  plugins: [react()],
  server: {
    port: webPort,
    strictPort: true,
    proxy: { '/ws': { target: `ws://127.0.0.1:${gamePort}`, ws: true } },
  },
  build: { outDir: 'dist', emptyOutDir: true },
});
