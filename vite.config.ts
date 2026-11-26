import { defineConfig } from 'vite';

// base './' so the build works from any GitHub Pages sub-path (/<repo>/).
export default defineConfig({
  base: './',
  worker: { format: 'es' },
  build: { target: 'es2022' },
  optimizeDeps: { exclude: ['manifold-3d'] },
  test: { environment: 'node', testTimeout: 60000 },
} as any);
