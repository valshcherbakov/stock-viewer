import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Vercel sets these during its build; they are public host names, not secrets.
// src/canonicalHost.js uses them to send per-deployment addresses to the main domain.
const vercel = {
  env: process.env.VERCEL_ENV || '',
  productionHost: process.env.VERCEL_PROJECT_PRODUCTION_URL || '',
  deploymentHosts: [process.env.VERCEL_URL, process.env.VERCEL_BRANCH_URL].filter(Boolean),
};

export default defineConfig({
  plugins: [react()],
  define: { __VERCEL__: JSON.stringify(vercel) },
  server: {
    proxy: {
      '/api': `http://localhost:${process.env.PORT || 8787}`,
      '/.well-known/oauth-': `http://localhost:${process.env.PORT || 8787}`,
    },
  },
  test: { environment: 'node' },
});
