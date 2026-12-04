/**
 * Console sign-up and password check. Lives in the gateway because hard rule 3 puts all
 * authentication there; it uses core's ports for everything else (storage, IDs, time, hashing).
 *
 * Step 2a only proves the credentials. Step 2b turns a successful login into an access token,
 * and step 2c adds the refresh token.
 */
import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import {
  type Clock,
  type IdGenerator,
  type Member,
  type MemberId,
  normalizeEmail,
  type OrganizationId,
  type PasswordHasher,
  toMemberId,
  toOrganizationId,
  type UnitOfWork,
} from '@notifyx/core';
import { CLOCK, ID_GENERATOR, PASSWORD_HASHER, UNIT_OF_WORK } from '@notifyx/infrastructure';

export interface RegisterInput {
  readonly organizationName: string;
  readonly email: string;
  readonly password: string;
}

export interface Registered {
  readonly organizationId: OrganizationId;
  readonly memberId: MemberId;
}

/** "Wrong email" and "wrong password" are deliberately the same answer: `verified: false`. */
export type CredentialCheck =
  { readonly verified: true; readonly member: Member } | { readonly verified: false };

@Injectable()
export class ConsoleAuthService {
  private dummyHash: Promise<string> | undefined;

  constructor(
    @Inject(UNIT_OF_WORK) private readonly unitOfWork: UnitOfWork,
    @Inject(PASSWORD_HASHER) private readonly hasher: PasswordHasher,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  /**
   * Creates an organization and its first member in one transaction.
   * Throws EmailAlreadyRegisteredError if the email belongs to any member already.
   */
  async register(input: RegisterInput): Promise<Registered> {
    // Hash BEFORE opening the transaction: hashing takes ~30 ms of CPU, and inside the
    // transaction it would hold a pooled database connection idle for that whole time.
    const passwordHash = await this.hasher.hash(input.password);
    const now = this.clock.now();
    const organizationId = toOrganizationId(this.ids.newId());
    const memberId = toMemberId(this.ids.newId());

    await this.unitOfWork.run(async ({ organizations, members }) => {
      await organizations.add({ id: organizationId, name: input.organizationName, createdAt: now });
      await members.add({
        id: memberId,
        organizationId,
        email: normalizeEmail(input.email),
        passwordHash,
        createdAt: now,
      });
    });

    return { organizationId, memberId };
  }

  async checkCredentials(email: string, password: string): Promise<CredentialCheck> {
    const member = await this.unitOfWork.run(({ members }) =>
      members.findByEmail(normalizeEmail(email)),
    );

    // Always run the slow hash, even when no member has this email. Skipping it would make
    // "unknown email" answer ~30 ms faster than "wrong password", and by timing responses an
    // attacker could list which emails have accounts, despite the identical error message.
    const passwordHash = member?.passwordHash ?? (await this.hashToCompareAgainst());
    const matches = await this.hasher.verify(password, passwordHash);

    return member !== undefined && matches ? { verified: true, member } : { verified: false };
  }

  /**
   * A real hash (same algorithm and cost as members' hashes, so it takes the same time) of a
   * random value nobody knows. Made once, on first use, and reused.
   */
  private hashToCompareAgainst(): Promise<string> {
    this.dummyHash ??= this.hasher.hash(randomUUID());
    return this.dummyHash;
  }
}
