/**
 * The TanStack Query key for this organization's API keys. One constant, so the list, create
 * and revoke always name the same cache entry: a typo here would leave the list stale after a
 * change. Sign-out clears the whole cache (resetTo in session.tsx), this entry included.
 */
export const API_KEYS_KEY = ['api-keys'] as const;
