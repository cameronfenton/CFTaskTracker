import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  server: {
    host: '0.0.0.0',
    port: 3000,
    strictPort: true,
    // Dev-only: forward API calls to the backend so the app is same-origin
    // from any host (localhost, 127.0.0.1, or a Tailscale IP) — no CORS needed.
    proxy: {
      '/api': { target: 'http://127.0.0.1:5002', changeOrigin: true },
    },
  },
});
