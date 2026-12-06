/**
 * Inputs for /console/api-keys, validated at the edge.
 */
import { z } from 'zod';

const NAME_MAX_LENGTH = 100;

export const createApiKeyBodySchema = z.object({
  // A label for people ("production server"), so trimmed and required: an empty name would
  // leave a list of keys nobody can tell apart.
  name: z.string().trim().min(1).max(NAME_MAX_LENGTH),
});

/**
 * The :id in DELETE /console/api-keys/:id. Checked BEFORE any query: the id column is a
 * Postgres uuid, and a malformed value would make the query itself fail (a 500) instead of
 * simply finding nothing.
 */
export const apiKeyIdSchema = z.uuid();
