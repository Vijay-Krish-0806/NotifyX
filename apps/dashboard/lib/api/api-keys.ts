/**
 * The dashboard's calls to /console/api-keys (see the endpoint table in docs/ARCHITECTURE.md).
 *
 * Every call goes through apiFetch, so it carries the member's access token and survives an
 * expired one (one shared refresh, one retry). The organization is never sent: the API takes it
 * from the token, so there is nothing here a member could change to reach another tenant's keys.
 *
 * Answers are parsed with zod instead of trusted with a type cast: if the API and the dashboard
 * ever disagree about a field, the page shows an error instead of rendering `undefined`.
 */
import { z } from 'zod';
import { ApiError } from './api-error';
import { apiFetch } from './session';

const apiKeySchema = z.object({
  id: z.string(),
  name: z.string(),
  keyPrefix: z.string(),
  createdAt: z.iso.datetime(),
  lastUsedAt: z.iso.datetime().nullable(),
  revokedAt: z.iso.datetime().nullable(),
});
export type ApiKey = z.infer<typeof apiKeySchema>;

const listSchema = z.object({ items: z.array(apiKeySchema) });

// The full key arrives exactly once, in the answer to create. It is the only field the list
// never has, which is why it is a separate type: code holding an ApiKey cannot leak a secret.
const createdSchema = apiKeySchema.extend({ key: z.string() });
export type CreatedApiKey = z.infer<typeof createdSchema>;

export async function listApiKeys(signal?: AbortSignal): Promise<ApiKey[]> {
  const response = await apiFetch('/console/api-keys', { signal });
  if (!response.ok) throw await ApiError.from(response);
  return listSchema.parse(await response.json()).items;
}

export async function createApiKey(name: string): Promise<CreatedApiKey> {
  const response = await apiFetch('/console/api-keys', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name }),
  });
  if (!response.ok) throw await ApiError.from(response);
  return createdSchema.parse(await response.json());
}

export async function revokeApiKey(id: string): Promise<void> {
  const response = await apiFetch(`/console/api-keys/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
  if (!response.ok) throw await ApiError.from(response);
}
