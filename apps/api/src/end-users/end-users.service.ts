/**
 * Store, read and delete an organization's end users for the public API.
 *
 * A thin APPLICATION SERVICE: it turns a validated request into a call on the repository, inside
 * one Unit of Work, and adds the two things only the server may decide: our own id and the
 * creation time. There is no business rule here to put in core (no state machine, no policy), so
 * a core use case would only forward arguments; when sending (step 4) needs one, it gets one.
 *
 * Every method takes the TenantContext the gateway verified and uses ITS organizationId. The
 * externalId comes from the URL, but it only ever names a person INSIDE that organization: the
 * same "user-42" sent by two tenants reaches two different rows (hard rule 4).
 */
import { Inject, Injectable } from '@nestjs/common';
import type { PutEndUserBody } from '@notifyx/contracts';
import {
  type Clock,
  type EndUser,
  type EndUserRemoval,
  type EndUserUpsert,
  type IdGenerator,
  normalizeEmail,
  type TenantContext,
  toEndUserId,
  type UnitOfWork,
} from '@notifyx/core';
import { CLOCK, ID_GENERATOR, UNIT_OF_WORK } from '@notifyx/infrastructure';

@Injectable()
export class EndUsersService {
  constructor(
    @Inject(UNIT_OF_WORK) private readonly unitOfWork: UnitOfWork,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  /**
   * Makes the end user equal to `fields` (PUT semantics). The id and createdAt built here are
   * used only if the person is new; for a known one the repository keeps the stored ones, so a
   * customer's nightly sync does not reset "first seen" every night.
   */
  put(tenant: TenantContext, externalId: string, fields: PutEndUserBody): Promise<EndUserUpsert> {
    const candidate: EndUser = {
      id: toEndUserId(this.ids.newId()),
      organizationId: tenant.organizationId,
      externalId,
      // Lowercased like members' emails, so "Ravi@Acme.com" and "ravi@acme.com" are one inbox
      // when we later look for duplicates or suppressions.
      email: fields.email === null ? null : normalizeEmail(fields.email),
      phone: fields.phone,
      locale: fields.locale,
      timezone: fields.timezone,
      createdAt: this.clock.now(),
    };
    return this.unitOfWork.run(({ endUsers }) => endUsers.upsert(candidate));
  }

  find(tenant: TenantContext, externalId: string): Promise<EndUser | undefined> {
    return this.unitOfWork.run(({ endUsers }) =>
      endUsers.findByExternalId(tenant.organizationId, externalId),
    );
  }

  /** @throws EndUserHasNotificationsError (409 at the edge) if notifications point at them. */
  remove(tenant: TenantContext, externalId: string): Promise<EndUserRemoval> {
    return this.unitOfWork.run(({ endUsers }) =>
      endUsers.remove(tenant.organizationId, externalId),
    );
  }
}
