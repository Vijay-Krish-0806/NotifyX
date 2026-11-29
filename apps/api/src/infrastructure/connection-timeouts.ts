/**
 * How long to wait for a TCP connection before giving up.
 *
 * Several drivers default to *no* timeout (node-postgres: connectionTimeoutMillis = 0). Then a
 * request made while the database host is unreachable (packets dropped, not refused) waits
 * forever, holding its slot in the pool and the HTTP request with it. A bounded wait turns
 * "hangs" into "fails quickly with an error", which callers and health checks can handle.
 */
export const CONNECT_TIMEOUT_MS = 2_000;
