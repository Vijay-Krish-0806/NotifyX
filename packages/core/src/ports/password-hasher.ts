/**
 * Port: turns a password into a hash that can be checked later but never reversed.
 *
 * Core cannot hash by itself (that needs node:crypto, which the dependency rule keeps out), and
 * the algorithm is an adapter decision: the adapter in packages/infrastructure uses argon2id.
 */
export interface PasswordHasher {
  /** A new hash with a fresh random salt: hashing the same password twice gives two strings. */
  hash(password: string): Promise<string>;

  /**
   * True only if `password` is the one `passwordHash` was made from.
   *
   * A wrong password is a normal answer (false), not an error. A `passwordHash` that is not a
   * hash this adapter understands throws: that is corrupt data, and treating it as "wrong
   * password" would hide the corruption.
   */
  verify(password: string, passwordHash: string): Promise<boolean>;
}
