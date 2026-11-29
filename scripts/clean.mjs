// Deletes build output directories: `node ../../scripts/clean.mjs dist`.
//
// Why a full build starts by deleting dist/: compilers only write files, they never remove
// them. If src/old-feature.ts is deleted, dist/old-feature.js stays behind and can still be
// imported, so a build could pass while depending on code that no longer exists.
//
// Why not let the compiler do it (Nest's `deleteOutDir`): that also runs in watch mode, where
// it deletes dist/ at startup while `node --watch dist/main.js` is already running. Node then
// loses track of main.js and never restarts. So only full builds clean; watch builds don't.
//
// A Node script instead of `rm -rf` so it works the same in PowerShell, cmd and bash.
import { rmSync } from 'node:fs';
import { resolve } from 'node:path';

const directories = process.argv.slice(2);
if (directories.length === 0) {
  console.error('Usage: node scripts/clean.mjs <dir> [<dir> ...]');
  process.exit(1);
}

for (const directory of directories) {
  // force: no error if it does not exist yet (first build). recursive: delete its contents.
  rmSync(resolve(directory), { recursive: true, force: true });
}
