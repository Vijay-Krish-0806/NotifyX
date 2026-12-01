import { fileURLToPath } from 'node:url';
import swc from 'unplugin-swc';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  // Same setup as apps/api: SWC compiles tests like the Nest build does, and the shared
  // package is loaded from its TypeScript source so tests never depend on a fresh build.
  plugins: [swc.vite({ module: { type: 'es6' } })],
  resolve: {
    alias: {
      // core too: infrastructure imports it, and its dist/ does not exist before a build (CI
      // runs tests first).
      '@notifyx/core': fileURLToPath(new URL('../../packages/core/src/index.ts', import.meta.url)),
      '@notifyx/infrastructure': fileURLToPath(
        new URL('../../packages/infrastructure/src/index.ts', import.meta.url),
      ),
    },
  },
  test: {
    include: ['src/**/*.spec.ts', 'test/**/*.e2e-spec.ts'],
  },
});
