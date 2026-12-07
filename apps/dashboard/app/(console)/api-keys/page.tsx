/**
 * /api-keys: create, list and revoke the keys a customer's servers use to call /v1.
 *
 * Inside the (console) group, so RequireSession guards it like every console page. The real
 * protection is the API: every call here needs a valid access token, and the organization comes
 * from that token, never from this page.
 */
import type { ReactNode } from 'react';
import { ApiKeysTable } from '@/components/api-keys/api-keys-table';
import { CreateApiKey } from '@/components/api-keys/create-api-key';

export default function ApiKeysPage(): ReactNode {
  return (
    <section className="flex flex-col gap-6">
      <header>
        <h1 className="text-2xl font-semibold tracking-tight">API keys</h1>
        <p className="text-muted-foreground text-sm">
          Your servers send these as <code>Authorization: Bearer nx_live_…</code>. Treat a key like
          a password: keep it in a secret manager, never in a browser or a repository.
        </p>
      </header>
      <CreateApiKey />
      <ApiKeysTable />
    </section>
  );
}
