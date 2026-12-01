/**
 * Runs the Prisma CLI (migrate deploy, migrate diff) against a given database, from tests.
 *
 * It runs the CLI's JavaScript entry with the current Node binary instead of `pnpm exec prisma`:
 * no shell, no Windows `.cmd` shim, and the exact Prisma version this package pins. The CLI
 * reads prisma.config.ts from the package root, and that config takes the URL from
 * DATABASE_URL, so the target database is chosen by setting that one variable.
 */
import { execFile } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const PRISMA_CLI = createRequire(import.meta.url).resolve('prisma/build/index.js');
const PACKAGE_ROOT = fileURLToPath(new URL('..', import.meta.url));
// Long enough for a cold CLI start on a slow CI runner, short enough that a hung command fails
// the run instead of blocking it until the job's own timeout.
const PRISMA_CLI_TIMEOUT_MS = 60_000;

export interface PrismaCliResult {
  /** 0 = success. `migrate diff --exit-code` also uses 2 = "the two sides differ". */
  readonly exitCode: number;
  /** stdout and stderr together, for assertion messages. */
  readonly output: string;
}

/**
 * Resolves with the exit code instead of rejecting on a non-zero one, because for some commands
 * a non-zero code is an answer, not a failure. It rejects only when the CLI could not run at
 * all or was killed by the timeout.
 */
export function runPrismaCli(
  args: readonly string[],
  databaseUrl: string,
): Promise<PrismaCliResult> {
  return new Promise((resolve, reject) => {
    execFile(
      process.execPath,
      [PRISMA_CLI, ...args],
      {
        cwd: PACKAGE_ROOT,
        env: { ...process.env, DATABASE_URL: databaseUrl },
        timeout: PRISMA_CLI_TIMEOUT_MS,
      },
      (error, stdout, stderr) => {
        const output = `${stdout}${stderr}`;
        if (error === null) {
          resolve({ exitCode: 0, output });
        } else if (typeof error.code === 'number') {
          resolve({ exitCode: error.code, output });
        } else {
          reject(
            new Error(`Prisma CLI did not finish (prisma ${args.join(' ')}):\n${output}`, {
              cause: error,
            }),
          );
        }
      },
    );
  });
}
