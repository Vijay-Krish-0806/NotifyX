/**
 * OrganizationRepository and MemberRepository (core ports) implemented with Prisma.
 *
 * Built only by PrismaUnitOfWork, with that transaction's client: sign-up writes an organization
 * and its first member, and a crash between the two must not leave an organization nobody can
 * log in to.
 */
import {
  EmailAlreadyRegisteredError,
  type EmailAddress,
  type Member,
  type MemberId,
  type MemberRepository,
  normalizeEmail,
  type Organization,
  type OrganizationId,
  type OrganizationRepository,
  toMemberId,
  toOrganizationId,
} from '@notifyx/core';
import type { Member as MemberRow, Prisma } from '../generated/prisma/client.js';
import { isUniqueViolationOf } from './prisma-errors.js';

// The name Prisma gave the unique index on members.email in the initial migration.
const MEMBER_EMAIL_UNIQUE = 'members_email_key';

export class PrismaOrganizationRepository implements OrganizationRepository {
  constructor(private readonly db: Prisma.TransactionClient) {}

  async add(organization: Organization): Promise<void> {
    await this.db.organization.create({
      data: { id: organization.id, name: organization.name, createdAt: organization.createdAt },
    });
  }

  async findById(id: OrganizationId): Promise<Organization | undefined> {
    const row = await this.db.organization.findUnique({ where: { id } });
    return row === null
      ? undefined
      : { id: toOrganizationId(row.id), name: row.name, createdAt: row.createdAt };
  }
}

export class PrismaMemberRepository implements MemberRepository {
  constructor(private readonly db: Prisma.TransactionClient) {}

  async add(member: Member): Promise<void> {
    try {
      await this.db.member.create({
        data: {
          id: member.id,
          organizationId: member.organizationId,
          email: member.email,
          passwordHash: member.passwordHash,
          createdAt: member.createdAt,
        },
      });
    } catch (error) {
      // The unique index decides, not a lookup beforehand: two sign-ups racing with the same
      // email would both pass a lookup, and only the index stops the second one.
      if (isUniqueViolationOf(error, MEMBER_EMAIL_UNIQUE)) {
        throw new EmailAlreadyRegisteredError();
      }
      throw error;
    }
  }

  async findByEmail(email: EmailAddress): Promise<Member | undefined> {
    const row = await this.db.member.findUnique({ where: { email } });
    return row === null ? undefined : toMember(row);
  }

  async findInOrganization(
    organizationId: OrganizationId,
    id: MemberId,
  ): Promise<Member | undefined> {
    // findFirst, not findUnique: the WHERE has the primary key AND the tenant, and the tenant
    // filter is the point.
    const row = await this.db.member.findFirst({ where: { id, organizationId } });
    return row === null ? undefined : toMember(row);
  }
}

function toMember(row: MemberRow): Member {
  return {
    id: toMemberId(row.id),
    organizationId: toOrganizationId(row.organizationId),
    // Already normalized when stored; normalizing again changes nothing and needs no cast.
    email: normalizeEmail(row.email),
    passwordHash: row.passwordHash,
    createdAt: row.createdAt,
  };
}
