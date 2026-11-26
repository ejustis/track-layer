import { defineConfig } from 'vite';

// base './' so the build works from any GitHub Pages sub-path (/<repo>/).
export default defineConfig({
  base: './',
  worker: { format: 'es' },
  build: { target: 'es2022' },
  optimizeDeps: { exclude: ['manifold-3d'] },
  // Benchmarks live in tests/bench and only run with BENCH=1 (npm run bench).
  test: { environment: 'node', testTimeout: 120000, include: process.env.BENCH ? ['tests/bench/*.test.ts'] : ['tests/*.test.ts'] },
} as any);
