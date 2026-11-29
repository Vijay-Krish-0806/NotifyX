import { describe, expect, it } from 'vitest';
import { type OrganizationId, toEndUserId, toOrganizationId } from './ids.js';

/**
 * What these tests check happens at compile time. `@ts-expect-error` says "the next line must
 * not compile". If someone weakens the brands (say, to plain `string`), the line compiles, the
 * directive itself becomes an error, and `pnpm typecheck` fails. The runtime assertions show
 * the other half: at runtime an ID is still an ordinary string.
 */
describe('branded IDs', () => {
  it('does not accept an end-user ID where an organization ID is expected', () => {
    const endUserId = toEndUserId('user-1');

    // @ts-expect-error: an EndUserId is not an OrganizationId, though both are strings.
    const organizationId: OrganizationId = endUserId;

    expect(organizationId).toBe('user-1');
  });

  it('does not accept a plain string where an organization ID is expected', () => {
    // @ts-expect-error: a string becomes an OrganizationId only through toOrganizationId.
    const organizationId: OrganizationId = 'org-acme';

    expect(organizationId).toBe(toOrganizationId('org-acme'));
  });
});
