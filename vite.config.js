import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  server: {
    proxy: {
      '/api': `http://localhost:${process.env.PORT || 8787}`,
      '/.well-known/oauth-': `http://localhost:${process.env.PORT || 8787}`,
    },
  },
  test: { environment: 'node' },
});
