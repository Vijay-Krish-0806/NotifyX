/**
 * CORS (Cross-Origin Resource Sharing): which browser pages may call this API.
 *
 * Why it exists: a browser runs code from many sites at once. Without a rule, a page on
 * evil.example could make your browser call our API and read the answer. So browsers apply
 * the same-origin policy: a page may only read responses from its own origin (scheme + host +
 * port). CORS is how a server makes a deliberate exception: "pages from THIS origin may read
 * my responses".
 *
 * Who it affects: only browsers. Customers' servers calling the public API with an API key are
 * not browsers, so CORS never applies to them (and an API key must never be in a browser).
 * Here it matters for one caller: our own dashboard, http://127.0.0.1:3001 in development,
 * calling the API on http://127.0.0.1:3000 (a different port is a different origin).
 *
 * How the browser checks:
 *   - "Simple" requests (a GET with no custom headers, like the status page's): the browser
 *     sends the request with an `Origin` header and only lets the page read the response if it
 *     carries `Access-Control-Allow-Origin` matching that origin.
 *   - Other requests (a JSON POST, a custom header): the browser first sends a "preflight"
 *     `OPTIONS` request asking permission, and only sends the real request if allowed.
 * CORS is enforced by the browser, not the server: it protects users' browsers, it does not
 * authenticate anyone. Authentication (M3) is still required on every request.
 */
import type { CorsOptions } from '@nestjs/common/interfaces/external/cors-options.interface.js';
import type { AppConfig } from '../config/config.schema.js';
import { REQUEST_ID_HEADER } from '../logging/logger-params.js';

// Browsers may cache a successful preflight for this long, saving an OPTIONS round trip per
// request. 10 minutes; browsers cap it themselves (Chromium at 2 hours).
const PREFLIGHT_CACHE_SECONDS = 600;

export function buildCorsOptions(config: AppConfig): CorsOptions {
  return {
    // An exact allowlist, never '*'. '*' would let any website's scripts read our responses,
    // and browsers refuse '*' together with cookies, which the refresh cookie needs.
    // The value is compared character for character with the browser's Origin header.
    origin: [config.dashboard.origin],
    // By default the browser only lets the page read a few "safe" response headers. The
    // dashboard may show the request ID, so a user can quote it when reporting a problem.
    exposedHeaders: [REQUEST_ID_HEADER],
    maxAge: PREFLIGHT_CACHE_SECONDS,
    // Access-Control-Allow-Credentials: true. The dashboard calls the auth endpoints with
    // fetch(..., { credentials: 'include' }) so the browser sends and stores the refresh
    // cookie. Without this header the browser still sends the request but hides the response
    // from the page (and so the new access token), making refresh useless.
    // Safe only together with the exact origin list above: credentials + '*' would let any
    // site make cookie-carrying calls and read the answers, so browsers forbid that pair.
    credentials: true,
  };
}
