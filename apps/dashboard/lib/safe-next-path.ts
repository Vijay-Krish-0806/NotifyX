/**
 * Where to go after login: the page the member was sent away from (`/login?next=/api-keys`).
 *
 * `next` comes from the URL, and anyone can send a member a link to
 *   /login?next=https://evil.example/fake-login
 * Following it blindly is an OPEN REDIRECT: the member logs in on our real page and lands on
 * the attacker's look-alike, which asks for the password "again". So only paths on our own site
 * are accepted:
 * - must start with exactly one "/" ("//evil.example" is a protocol-relative URL to another
 *   host, and browsers treat "/\evil.example" the same way);
 * - anything else falls back to the home page.
 */
const HOME = '/';

export function safeNextPath(next: string | null | undefined): string {
  if (next?.startsWith('/') !== true) return HOME;
  if (next.startsWith('//') || next.startsWith('/\\')) return HOME;
  return next;
}
