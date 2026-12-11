import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

// Dev server proxies the API so the browser sees one origin, exactly like nginx in production.
const target = process.env.VITE_API_PROXY ?? 'http://localhost:3000';

export default defineConfig({
  plugins: [react()],
  server: { port: 5173, proxy: { '/api': target, '/health': target } },
  build: { outDir: 'dist', sourcemap: false, chunkSizeWarningLimit: 400 },
  test: { environment: 'node', include: ['src/**/*.test.ts'] },
});
