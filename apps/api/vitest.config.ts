import { fileURLToPath } from 'node:url';
import swc from 'unplugin-swc';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  // Compile tests with SWC, like the Nest build, so decorators and the parameter-type
  // metadata Nest's dependency injection reads behave the same in tests as at runtime
  // (the approach in the NestJS SWC recipe).
  plugins: [swc.vite({ module: { type: 'es6' } })],
  resolve: {
    alias: {
      // At runtime Node loads the package's compiled dist/. Tests use its TypeScript source
      // instead, so they always run the current code and never depend on a fresh build.
      // core too: infrastructure imports it, and its dist/ does not exist before a build (CI
      // runs tests first).
      '@notifyx/contracts': fileURLToPath(
        new URL('../../packages/contracts/src/index.ts', import.meta.url),
      ),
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
