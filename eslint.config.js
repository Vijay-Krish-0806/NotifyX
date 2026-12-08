// Shared lint rules for every package. Packages do not keep their own ESLint config.
import js from '@eslint/js';
import nextPlugin from '@next/eslint-plugin-next';
import prettier from 'eslint-config-prettier';
import reactHooks from 'eslint-plugin-react-hooks';
import { defineConfig, globalIgnores } from 'eslint/config';
import globals from 'globals';
import tseslint from 'typescript-eslint';

const CORE_DEPENDENCY_MESSAGE =
  'packages/core imports only its own files. Define a port (interface) in core and implement it ' +
  'in packages/infrastructure instead.';

// Matches every import source that does not start with './' or '../': npm packages, workspace
// packages (@notifyx/*) and Node built-ins (node:crypto) alike.
const CORE_ONLY_RELATIVE = { regex: String.raw`^(?!\.{1,2}/)`, message: CORE_DEPENDENCY_MESSAGE };

// HttpException and every subclass @nestjs/common exports (checked against @nestjs/common 12.6.3).
const NEST_HTTP_EXCEPTIONS = [
  'HttpException',
  'BadRequestException',
  'UnauthorizedException',
  'ForbiddenException',
  'NotFoundException',
  'MethodNotAllowedException',
  'NotAcceptableException',
  'RequestTimeoutException',
  'ConflictException',
  'GoneException',
  'PreconditionFailedException',
  'PayloadTooLargeException',
  'UnsupportedMediaTypeException',
  'ImATeapotException',
  'MisdirectedException',
  'UnprocessableEntityException',
  'InternalServerErrorException',
  'NotImplementedException',
  'BadGatewayException',
  'ServiceUnavailableException',
  'GatewayTimeoutException',
  'HttpVersionNotSupportedException',
];

export default defineConfig(
  globalIgnores([
    '**/dist/',
    '**/.next/',
    '**/coverage/',
    // Prisma Client: generated code, rewritten on every `prisma generate`.
    'packages/infrastructure/src/generated/',
  ]),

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

  // The dependency rule (plan 5.2): the domain depends on nothing outside itself. If core could
  // import Prisma or NestJS, the business rules would be tied to one database and one framework
  // and could no longer be tested or reused without them. This lint block is the guard that
  // fails CI; tsconfig rootDir (no files outside src/) and `types: []` (no Node globals) in
  // packages/core cover the routes lint cannot see.
  {
    files: ['packages/core/src/**/*.ts'],
    rules: {
      // An allowlist, not a denylist: only relative imports inside the package pass. A denylist
      // (@prisma/*, @nestjs/*, ...) would wave through whichever library nobody thought of; an
      // allowlist fails closed. It also blocks `import type`, so core cannot even borrow a type.
      '@typescript-eslint/no-restricted-imports': ['error', { patterns: [CORE_ONLY_RELATIVE] }],
      // The import rule only sees import and export statements. These two forms are expressions
      // and types, so without this an `await import('pg')` would slip through.
      'no-restricted-syntax': [
        'error',
        { selector: 'ImportExpression', message: CORE_DEPENDENCY_MESSAGE },
        { selector: 'TSImportType', message: CORE_DEPENDENCY_MESSAGE },
      ],
    },
  },
  // Tests in core may also import the test runner. It is a dev dependency and never ships:
  // tsconfig.build.json excludes spec files from dist/.
  {
    files: ['packages/core/src/**/*.spec.ts'],
    rules: {
      '@typescript-eslint/no-restricted-imports': [
        'error',
        { patterns: [{ ...CORE_ONLY_RELATIVE, regex: String.raw`^(?!\.{1,2}/|vitest$)` }] },
      ],
    },
  },

  // packages/contracts is loaded by the API (Node) AND the dashboard (browser), so it may import
  // only zod and its own files. A Nest or Node import here would break the browser build, or
  // drag a server library into every page. Same allowlist idea as core: it fails closed.
  {
    files: ['packages/contracts/src/**/*.ts'],
    rules: {
      '@typescript-eslint/no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              regex: String.raw`^(?!\.{1,2}/|zod$)`,
              message: 'packages/contracts imports only zod and its own files.',
            },
          ],
        },
      ],
    },
  },
  {
    files: ['packages/contracts/src/**/*.spec.ts'],
    rules: {
      '@typescript-eslint/no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              regex: String.raw`^(?!\.{1,2}/|zod$|vitest$)`,
              message: 'packages/contracts imports only zod and its own files.',
            },
          ],
        },
      ],
    },
  },

  // The API's error contract (apps/api/src/http/problem.ts): every error response carries a
  // stable `code`. Nest's built-in exceptions carry only a status and English text, so a route
  // that threw one would send an error clients cannot branch on. Throw HttpProblem instead. The
  // two files that only CATCH these classes (the global filter, the readiness filter) disable
  // the rule on their import line, with the reason.
  {
    files: ['apps/api/src/**/*.ts'],
    rules: {
      '@typescript-eslint/no-restricted-imports': [
        'error',
        {
          paths: [
            {
              name: '@nestjs/common',
              importNames: NEST_HTTP_EXCEPTIONS,
              message:
                'Throw HttpProblem (apps/api/src/http/problem.ts) so the error has a stable code.',
            },
          ],
        },
      ],
    },
  },

  // The dashboard runs in the browser and uses React and Next.js, so it gets their rules on
  // top of the shared ones. Next's all-in-one `eslint-config-next` is not used: it brings its
  // own typescript-eslint setup, which would clash with the strict one above.
  //   core-web-vitals: Next.js rules (use <Link> for internal links, next/font, image sizing)
  //   react-hooks: hooks called unconditionally, effect dependencies listed, pure render code
  {
    files: ['apps/dashboard/**/*.{ts,tsx}'],
    extends: [nextPlugin.configs['core-web-vitals'], reactHooks.configs.flat.recommended],
    languageOptions: { globals: globals.browser },
    settings: { next: { rootDir: 'apps/dashboard/' } },
  },

  // shadcn/ui components are generated by its CLI (`shadcn add`), which rewrites these files
  // on every add or update. They declare no return types; requiring them would mean hand-editing
  // generated code that the next update overwrites. Every type-aware safety rule still applies.
  {
    files: ['apps/dashboard/components/ui/**/*.tsx'],
    rules: { '@typescript-eslint/explicit-module-boundary-types': 'off' },
  },

  // Plain JS files (this config, future tool configs) are not part of any tsconfig.
  {
    files: ['**/*.js', '**/*.mjs', '**/*.cjs'],
    extends: [tseslint.configs.disableTypeChecked],
  },

  // Last, so it switches off every stylistic rule that would fight Prettier.
  prettier,
);
