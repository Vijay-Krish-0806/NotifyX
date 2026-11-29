/**
 * The dashboard's configuration: where the API lives.
 *
 * NEXT_PUBLIC_ variables are special in Next.js: at BUILD time, Next replaces every literal
 * `process.env.NEXT_PUBLIC_...` in the code with its value, so the value ends up inside the
 * JavaScript sent to every browser. Two consequences:
 *   1. Never put a secret in a NEXT_PUBLIC_ variable. Anyone can read it in the page source.
 *      (The API URL is fine: the browser has to know it anyway.)
 *   2. It is fixed when the app is built. Changing it later means rebuilding.
 * The replacement only works for the literal expression `process.env.NEXT_PUBLIC_API_URL`;
 * reading it any other way (destructuring, `process.env[name]`) gives undefined in the browser.
 *
 * Same fail-fast rule as the API and worker: validate once, and stop with a clear message if
 * it is missing or malformed, rather than calling `undefined/health/ready` at runtime.
 */
import { z } from 'zod';

const apiUrlSetting = z
  .url({ protocol: /^https?$/ })
  // "http://127.0.0.1:3000/" and "http://127.0.0.1:3000" should both work; paths are joined
  // onto it below, so drop a trailing slash to avoid "//health".
  .transform((value) => value.replace(/\/+$/, ''));

function readApiBaseUrl(): string {
  const result = apiUrlSetting.safeParse(process.env.NEXT_PUBLIC_API_URL);
  if (!result.success) {
    throw new Error(
      'NEXT_PUBLIC_API_URL must be the API base URL, e.g. http://127.0.0.1:3000 ' +
        '(set it before `next dev` or `next build`)',
    );
  }
  return result.data;
}

export const API_BASE_URL = readApiBaseUrl();
