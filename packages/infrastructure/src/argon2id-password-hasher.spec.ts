import { describe, expect, it } from 'vitest';
import { type Argon2idCost, Argon2idPasswordHasher } from './argon2id-password-hasher.js';

// The smallest cost argon2 accepts (8 KiB per lane): these tests check behaviour, not strength,
// and the production cost would make every test ~30 ms slower for no extra coverage.
const TEST_COST: Argon2idCost = { memoryKib: 8, passes: 1, parallelism: 1 };
const PASSWORD = 'correct horse battery staple';

describe('Argon2idPasswordHasher', () => {
  const hasher = new Argon2idPasswordHasher(TEST_COST);

  it('verifies the password a hash was made from', async () => {
    const hash = await hasher.hash(PASSWORD);

    expect(await hasher.verify(PASSWORD, hash)).toBe(true);
  });

  it('rejects any other password', async () => {
    const hash = await hasher.hash(PASSWORD);

    expect(await hasher.verify('correct horse battery stapler', hash)).toBe(false);
  });

  it('gives the same password a different hash every time, because of the random salt', async () => {
    expect(await hasher.hash(PASSWORD)).not.toBe(await hasher.hash(PASSWORD));
  });

  it('stores the algorithm, version and cost settings in the standard PHC format', async () => {
    const hash = await hasher.hash(PASSWORD);

    expect(hash).toMatch(/^\$argon2id\$v=19\$m=8,t=1,p=1\$[A-Za-z0-9+/]{22}\$[A-Za-z0-9+/]{43}$/);
  });

  it('never contains the password', async () => {
    expect(await hasher.hash(PASSWORD)).not.toContain(PASSWORD);
  });

  it('still verifies hashes made with an older cost after the cost is raised', async () => {
    const oldHash = await hasher.hash(PASSWORD);
    const stronger = new Argon2idPasswordHasher({ memoryKib: 16, passes: 2, parallelism: 1 });

    expect(await stronger.verify(PASSWORD, oldHash)).toBe(true);
  });

  it('treats the same characters typed in different Unicode forms as one password', async () => {
    const composed = 'café au lait at noon'; // é as one character
    const decomposed = 'café au lait at noon'; // e + combining accent

    const hash = await hasher.hash(composed);

    expect(await hasher.verify(decomposed, hash)).toBe(true);
  });

  it('throws on a stored value that is not an argon2id hash, instead of answering false', async () => {
    await expect(hasher.verify(PASSWORD, 'plaintext-password')).rejects.toThrow(
      'not an argon2id PHC string',
    );
  });
});
