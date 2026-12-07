import {
  EmailAlreadyRegisteredError,
  type Member,
  normalizeEmail,
  type Organization,
  toMemberId,
  toOrganizationId,
} from '@notifyx/core';
import { describe, expect, it } from 'vitest';
import { openTestDatabase } from '../../test/test-database.js';
import { UuidV7IdGenerator } from '../uuid-v7-id-generator.js';
import { PrismaUnitOfWork } from './prisma-unit-of-work.js';

const ids = new UuidV7IdGenerator();

function newOrganization(): Organization {
  return { id: toOrganizationId(ids.newId()), name: 'Initech', createdAt: new Date() };
}

function newMember(organization: Organization, email = 'peter@initech.example'): Member {
  return {
    id: toMemberId(ids.newId()),
    organizationId: organization.id,
    email: normalizeEmail(email),
    passwordHash: '$argon2id$v=19$m=8,t=1,p=1$c2FsdHNhbHRzYWx0c2FsdA$aGFzaA',
    createdAt: new Date(),
  };
}

// Through the Unit of Work, the way sign-up will use them: organization and member together.
describe('Prisma account repositories', () => {
  it('stores an organization with its first member, and finds the member by email', async () => {
    const unitOfWork = new PrismaUnitOfWork(await openTestDatabase());
    const organization = newOrganization();
    const member = newMember(organization);

    await unitOfWork.run(async ({ organizations, members }) => {
      await organizations.add(organization);
      await members.add(member);
    });

    const found = await unitOfWork.run(({ members }) => members.findByEmail(member.email));
    expect(found).toEqual(member);
  });

  it('finds no member for an email nobody registered', async () => {
    const unitOfWork = new PrismaUnitOfWork(await openTestDatabase());

    const found = await unitOfWork.run(({ members }) =>
      members.findByEmail(normalizeEmail('nobody@nowhere.example')),
    );

    expect(found).toBeUndefined();
  });

  it('reports a taken email as EmailAlreadyRegisteredError, even from another organization', async () => {
    const prisma = await openTestDatabase();
    const unitOfWork = new PrismaUnitOfWork(prisma);
    const first = newOrganization();
    await unitOfWork.run(async ({ organizations, members }) => {
      await organizations.add(first);
      await members.add(newMember(first));
    });

    const second = newOrganization();
    const signUpAgain = unitOfWork.run(async ({ organizations, members }) => {
      await organizations.add(second);
      await members.add(newMember(second, 'Peter@Initech.example'));
    });

    await expect(signUpAgain).rejects.toBeInstanceOf(EmailAlreadyRegisteredError);
    // The second organization was written first in the same transaction and rolled back with
    // the member: no organization is left behind that nobody can log in to.
    expect(await prisma.organization.count()).toBe(1);
  });

  it('does not report other unique violations as a taken email', async () => {
    const unitOfWork = new PrismaUnitOfWork(await openTestDatabase());
    const organization = newOrganization();
    const member = newMember(organization);
    await unitOfWork.run(async ({ organizations, members }) => {
      await organizations.add(organization);
      await members.add(member);
    });

    // Same primary key, different email: a unique violation, but not on members_email_key.
    const duplicateId = unitOfWork.run(({ members }) =>
      members.add({ ...member, email: normalizeEmail('other@initech.example') }),
    );

    await expect(duplicateId).rejects.not.toBeInstanceOf(EmailAlreadyRegisteredError);
    await expect(duplicateId).rejects.toMatchObject({ code: 'P2002' });
  });

  it('finds the signed-in member and their organization', async () => {
    const unitOfWork = new PrismaUnitOfWork(await openTestDatabase());
    const organization = newOrganization();
    const member = newMember(organization);
    await unitOfWork.run(async ({ organizations, members }) => {
      await organizations.add(organization);
      await members.add(member);
    });

    const foundOrganization = await unitOfWork.run(({ organizations }) =>
      organizations.findById(organization.id),
    );
    const foundMember = await unitOfWork.run(({ members }) =>
      members.findInOrganization(organization.id, member.id),
    );

    expect(foundOrganization).toEqual(organization);
    expect(foundMember).toEqual(member);
  });

  it('does not find a member through another organization, even with the exact member ID', async () => {
    const unitOfWork = new PrismaUnitOfWork(await openTestDatabase());
    const initech = newOrganization();
    const globex = newOrganization();
    const peter = newMember(initech);
    await unitOfWork.run(async ({ organizations, members }) => {
      await organizations.add(initech);
      await organizations.add(globex);
      await members.add(peter);
    });

    const found = await unitOfWork.run(({ members }) =>
      members.findInOrganization(globex.id, peter.id),
    );

    expect(found).toBeUndefined();
  });
});
