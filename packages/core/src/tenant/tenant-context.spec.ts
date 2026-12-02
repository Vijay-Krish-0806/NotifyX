import { describe, expect, it } from 'vitest';
import { toMemberId } from '../shared/ids.js';
import type { Actor, TenantContext } from './tenant-context.js';

/**
 * Like ids.spec.ts, the checks that matter are compile-time ones (`@ts-expect-error` lines);
 * `pnpm typecheck` fails if the types are ever loosened.
 */
describe('TenantContext', () => {
  it('does not let an API-key actor carry a member ID', () => {
    // @ts-expect-error: the 'apiKey' branch has an apiKeyId and no memberId.
    const actor: Actor = { kind: 'apiKey', memberId: toMemberId('member-1') };

    expect(actor.kind).toBe('apiKey');
  });

  it('cannot be built without an organization', () => {
    // @ts-expect-error: every context names its tenant; there is no "no tenant" context.
    const tenant: TenantContext = { actor: { kind: 'member', memberId: toMemberId('m-1') } };

    expect(tenant.organizationId).toBeUndefined();
  });
});
