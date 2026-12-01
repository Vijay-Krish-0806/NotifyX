import { describe, expect, it } from 'vitest';
import { runPrismaCli } from '../../test/prisma-cli.js';
import { createTestDatabase } from '../../test/test-database.js';

describe('database migrations', () => {
  // The global setup already proved every migration applies to an empty database. This checks
  // the other half: that the migrations build exactly what schema.prisma describes. It fails
  // when someone edits the schema and forgets `pnpm db:migrate`, or hand-edits a migration so
  // it no longer matches the schema.
  it('produce exactly the schema described in schema.prisma', async () => {
    const databaseUrl = await createTestDatabase();

    const diff = await runPrismaCli(
      [
        'migrate',
        'diff',
        '--from-config-datasource',
        '--to-schema',
        'prisma/schema.prisma',
        '--exit-code',
      ],
      databaseUrl,
    );

    // On failure the message is the SQL that would close the gap, which says what is missing.
    expect(diff.exitCode, diff.output).toBe(0);
  });
});
