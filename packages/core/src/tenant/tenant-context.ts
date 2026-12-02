/**
 * Who is making this request, and which tenant (organization) they act for.
 *
 * Only the gateway creates one, and only after it has checked a credential: a console session
 * or an API key. Everything after the gateway (controllers, use cases, repositories) receives it
 * as an argument and takes `organizationId` from it. That is how hard rule 4 holds: the tenant
 * comes from what the caller proved, never from a body field or a URL the caller typed.
 *
 * It lives in core, not in the API, because use cases need it as an input ("create a
 * notification *for this tenant*") and core cannot import anything from the API.
 *
 * Passing it explicitly, rather than reading it from request-wide storage (AsyncLocalStorage),
 * is deliberate: a function that touches tenant data has a `tenant` parameter, so forgetting it
 * is a compile error instead of a cross-tenant leak found in production.
 */
import type { ApiKeyId, MemberId, OrganizationId } from '../shared/ids.js';

/**
 * The authenticated caller. A discriminated union: `kind` tells TypeScript which ID exists, so
 * code that needs a member (for example "change my password") must check `kind === 'member'`
 * first, and an API key can never be mistaken for a person.
 */
export type Actor =
  | { readonly kind: 'member'; readonly memberId: MemberId }
  | { readonly kind: 'apiKey'; readonly apiKeyId: ApiKeyId };

export interface TenantContext {
  readonly organizationId: OrganizationId;
  readonly actor: Actor;
}
