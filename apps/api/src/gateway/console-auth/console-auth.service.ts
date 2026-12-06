/**
 * Console sign-up and password check. Lives in the gateway because hard rule 3 puts all
 * authentication there; it uses core's ports for everything else (storage, IDs, time, hashing).
 *
 * A successful login returns a short-lived access token (session/access-tokens.ts) and a
 * long-lived refresh token (session/refresh-tokens.ts); refresh trades the second for new ones,
 * and logout revokes it.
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
import { AccessTokens, type IssuedAccessToken } from '../session/access-tokens.js';
import { type IssuedRefreshToken, RefreshTokens } from '../session/refresh-tokens.js';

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

/** What a successful login or refresh hands the client: one token of each kind. */
export interface SessionTokens {
  readonly accessToken: IssuedAccessToken;
  readonly refreshToken: IssuedRefreshToken;
}

export type LoginOutcome =
  ({ readonly loggedIn: true } & SessionTokens) | { readonly loggedIn: false };

export type RefreshOutcome =
  ({ readonly refreshed: true } & SessionTokens) | { readonly refreshed: false };

@Injectable()
export class ConsoleAuthService {
  private dummyHash: Promise<string> | undefined;

  constructor(
    @Inject(UNIT_OF_WORK) private readonly unitOfWork: UnitOfWork,
    @Inject(PASSWORD_HASHER) private readonly hasher: PasswordHasher,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly accessTokens: AccessTokens,
    private readonly refreshTokens: RefreshTokens,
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

  /** Checks the password and, only if it matches, starts a session: both tokens. */
  async logIn(email: string, password: string): Promise<LoginOutcome> {
    const result = await this.checkCredentials(email, password);
    if (!result.verified) return { loggedIn: false };

    const { id: memberId, organizationId } = result.member;
    const refreshToken = await this.refreshTokens.startFamily(memberId);
    const accessToken = await this.accessTokens.issue({ memberId, organizationId });
    return { loggedIn: true, accessToken, refreshToken };
  }

  /**
   * Trades a refresh token for a new pair. Reused, unknown and expired tokens all come back as
   * `refreshed: false`: the caller must sign in again either way, and telling them apart would
   * only help someone probing with stolen tokens.
   */
  async refresh(presentedRefreshToken: string): Promise<RefreshOutcome> {
    const rotation = await this.refreshTokens.rotate(presentedRefreshToken);
    if (rotation.kind !== 'rotated') return { refreshed: false };

    const accessToken = await this.accessTokens.issue(rotation.subject);
    return { refreshed: true, accessToken, refreshToken: rotation.refreshToken };
  }

  /** Revokes the presented refresh token's family. Unknown tokens end nothing, silently. */
  logOut(presentedRefreshToken: string): Promise<void> {
    return this.refreshTokens.endFamily(presentedRefreshToken);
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
