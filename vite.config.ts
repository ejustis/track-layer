import { defineConfig } from 'vite';
import { readFileSync } from 'node:fs';

const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')) as { version: string };

// base './' so the build works from any GitHub Pages sub-path (/<repo>/).
export default defineConfig({
  base: './',
  define: { __APP_VERSION__: JSON.stringify(pkg.version) },
  worker: { format: 'es' },
  build: { target: 'es2022' },
  optimizeDeps: { exclude: ['manifold-3d'] },
  // Benchmarks live in tests/bench and only run with BENCH=1 (npm run bench).
  test: { environment: 'node', testTimeout: 120000, include: process.env.BENCH ? ['tests/bench/*.test.ts'] : ['tests/*.test.ts'] },
} as any);
