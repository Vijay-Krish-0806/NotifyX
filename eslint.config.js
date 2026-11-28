// Shared lint rules for every package. Packages do not keep their own ESLint config.
import js from '@eslint/js';
import prettier from 'eslint-config-prettier';
import { defineConfig, globalIgnores } from 'eslint/config';
import globals from 'globals';
import tseslint from 'typescript-eslint';

export default defineConfig(
  globalIgnores(['**/dist/', '**/.next/', '**/coverage/']),

  js.configs.recommended,

  // Type-aware rules: they need the TypeScript program, so they find bugs plain
  // syntax rules cannot (an un-awaited promise, `any` leaking out of a call).
  tseslint.configs.strictTypeChecked,
  tseslint.configs.stylisticTypeChecked,
  {
    languageOptions: {
      globals: globals.node,
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      // Plan 7.1: no hidden failures. Every promise is awaited, returned or handled.
      '@typescript-eslint/no-floating-promises': 'error',
      '@typescript-eslint/explicit-module-boundary-types': 'error',
      eqeqeq: ['error', 'always'],
      // NestJS modules are empty classes that exist only to carry a @Module() decorator.
      '@typescript-eslint/no-extraneous-class': ['error', { allowWithDecorator: true }],
    },
  },

  // Plain JS files (this config, future tool configs) are not part of any tsconfig.
  {
    files: ['**/*.js', '**/*.mjs', '**/*.cjs'],
    extends: [tseslint.configs.disableTypeChecked],
  },

  // Last, so it switches off every stylistic rule that would fight Prettier.
  prettier,
);
