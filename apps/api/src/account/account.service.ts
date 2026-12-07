/**
 * Reads about the caller's own account. Every read takes the TenantContext the gateway
 * verified and uses ITS IDs: the member and organization asked for are always the caller's own.
 */
import { Inject, Injectable } from '@nestjs/common';
import type { TenantContext, UnitOfWork } from '@notifyx/core';
import { UNIT_OF_WORK } from '@notifyx/infrastructure';
import { HttpProblem } from '../http/problem.js';

const NOT_FOUND = 404;

export interface MemberProfile {
  readonly email: string;
  readonly organizationName: string;
}

@Injectable()
export class AccountService {
  constructor(@Inject(UNIT_OF_WORK) private readonly unitOfWork: UnitOfWork) {}

  async profileOf(tenant: TenantContext): Promise<MemberProfile> {
    if (tenant.actor.kind !== 'member') {
      throw new Error(`profileOf called with a ${tenant.actor.kind} actor`);
    }
    const { memberId } = tenant.actor;

    // One transaction, so the two reads see the same moment of the database.
    const { member, organization } = await this.unitOfWork.run(
      async ({ members, organizations }) => ({
        member: await members.findInOrganization(tenant.organizationId, memberId),
        organization: await organizations.findById(tenant.organizationId),
      }),
    );
    // A valid token for a member who no longer exists. Members cannot be removed yet, so this
    // is not expected; if it happens, say "not found" rather than invent a profile.
    if (member === undefined || organization === undefined) {
      throw new HttpProblem(NOT_FOUND, 'member.not_found', 'Member not found');
    }
    return { email: member.email, organizationName: organization.name };
  }
}
