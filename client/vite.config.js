import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: {
      '/auth': 'http://127.0.0.1:8080',
      '/stream': 'http://127.0.0.1:8080',
      '/songs': 'http://127.0.0.1:8080',
      '/library': 'http://127.0.0.1:8080',
      '/favorites': 'http://127.0.0.1:8080',
      '/playlists': 'http://127.0.0.1:8080',
      '/radio': 'http://127.0.0.1:8080',
      '/state': 'http://127.0.0.1:8080',
      '/sync': 'http://127.0.0.1:8080',
      '/ws/sync': {
        target: 'ws://127.0.0.1:8080',
        ws: true,
      },
    },
  },
});