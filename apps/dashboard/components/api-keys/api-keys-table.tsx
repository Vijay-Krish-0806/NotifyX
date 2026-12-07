'use client';

/**
 * The organization's API keys, newest first, as the API lists them.
 *
 * What a row shows is deliberately only what is safe to show: the name, the prefix (nx_live_
 * plus 12 random characters: enough to match a key in your config, useless to an attacker,
 * who would still need the 43-character secret after it) and dates.
 * The full key is not in this data at all; see create-api-key.tsx.
 *
 * Revoked keys stay in the list, greyed out, because "was this key ever ours, and when did it
 * stop working?" is exactly what you ask after a leak.
 */
import { useQuery } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { type ApiKey, listApiKeys } from '@/lib/api/api-keys';
import { describeFailure } from '@/lib/form-errors';
import { API_KEYS_KEY } from './query-keys';
import { RevokeApiKey } from './revoke-api-key';

// undefined locale = the member's own; dates are shown in their time zone.
const DATE_TIME = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });

export function ApiKeysTable(): ReactNode {
  const keys = useQuery({
    queryKey: API_KEYS_KEY,
    queryFn: ({ signal }) => listApiKeys(signal),
  });

  if (keys.isPending) {
    return (
      <div aria-busy="true" aria-label="Loading API keys" className="flex flex-col gap-2">
        <Skeleton className="h-8 w-full" />
        <Skeleton className="h-8 w-full" />
      </div>
    );
  }
  if (keys.isError) {
    return (
      <div role="alert" className="flex items-center gap-3 text-sm">
        <span>Could not load API keys. {describeFailure(keys.error)}</span>
        <Button variant="outline" size="sm" onClick={() => void keys.refetch()}>
          Try again
        </Button>
      </div>
    );
  }
  if (keys.data.length === 0) {
    return (
      <p className="text-muted-foreground text-sm">
        No API keys yet. Create one to send notifications from your servers.
      </p>
    );
  }

  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>Name</TableHead>
          <TableHead>Key</TableHead>
          <TableHead>Created</TableHead>
          <TableHead>Last used</TableHead>
          <TableHead>
            <span className="sr-only">Status and actions</span>
          </TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {keys.data.map((apiKey) => (
          <ApiKeyRow key={apiKey.id} apiKey={apiKey} />
        ))}
      </TableBody>
    </Table>
  );
}

function ApiKeyRow({ apiKey }: { readonly apiKey: ApiKey }): ReactNode {
  const revoked = apiKey.revokedAt !== null;
  return (
    <TableRow className={revoked ? 'text-muted-foreground' : undefined}>
      <TableCell className="font-medium">{apiKey.name}</TableCell>
      <TableCell className="font-mono text-xs">{apiKey.keyPrefix}…</TableCell>
      <TableCell>{formatDate(apiKey.createdAt)}</TableCell>
      {/* The API records use at most once a minute per key, so this can lag by a minute. */}
      <TableCell>{apiKey.lastUsedAt === null ? 'Never' : formatDate(apiKey.lastUsedAt)}</TableCell>
      <TableCell className="text-right">
        {revoked ? (
          <Badge variant="outline" title={`Revoked ${formatDate(apiKey.revokedAt)}`}>
            Revoked
          </Badge>
        ) : (
          <RevokeApiKey apiKey={apiKey} />
        )}
      </TableCell>
    </TableRow>
  );
}

function formatDate(iso: string | null): string {
  return iso === null ? '' : DATE_TIME.format(new Date(iso));
}
