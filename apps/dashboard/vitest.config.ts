import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  // Compiles JSX the way React expects, so components render in tests as in the app.
  plugins: [react()],
  resolve: {
    // The same `@/...` alias as tsconfig.json, so imports resolve identically in tests.
    alias: { '@': fileURLToPath(new URL('./', import.meta.url)) },
  },
  test: {
    // jsdom: a simulated browser (document, window) inside Node, so components can render
    // without a real browser.
    environment: 'jsdom',
    include: ['**/*.spec.{ts,tsx}'],
    exclude: ['node_modules/**', '.next/**'],
    setupFiles: ['./vitest.setup.ts'],
    // lib/env.ts validates this at import time; tests use a fixed, obviously local value.
    env: { NEXT_PUBLIC_API_URL: 'http://api.test' },
  },
});
