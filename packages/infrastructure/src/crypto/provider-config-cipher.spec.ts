import { randomBytes } from 'node:crypto';
import { Channel } from '@notifyx/core';
import { describe, expect, it } from 'vitest';
import { providerConfigKeySetting } from '../settings.js';
import {
  ProviderConfigCipher,
  ProviderConfigDecryptionError,
  type ProviderConfigBinding,
} from './provider-config-cipher.js';

const ACME: ProviderConfigBinding = {
  organizationId: '019ad000-0000-7000-8000-000000000a00',
  channel: Channel.EMAIL,
  type: 'smtp',
};
const SETTINGS = { host: 'smtp.acme.example', port: 587, auth: { user: 'acme', pass: 's3cret' } };

const key = (version: number) => ({ version, key: new Uint8Array(randomBytes(32)) });

/** Expects decrypt to fail with this reason. */
function expectFailure(run: () => unknown, reason: ProviderConfigDecryptionError['reason']): void {
  expect(run).toThrow(ProviderConfigDecryptionError);
  expect(run).toThrow(expect.objectContaining({ reason }));
}

describe('ProviderConfigCipher', () => {
  it('decrypts what it encrypted, for the same row', () => {
    const cipher = new ProviderConfigCipher(key(1));

    expect(cipher.decrypt(cipher.encrypt(SETTINGS, ACME), ACME)).toEqual(SETTINGS);
  });

  it('never stores the settings readably', () => {
    const blob = new ProviderConfigCipher(key(1)).encrypt(SETTINGS, ACME);

    expect(Buffer.from(blob).toString('latin1')).not.toContain('s3cret');
  });

  it('uses a fresh IV each time, so the same settings never give the same bytes', () => {
    const cipher = new ProviderConfigCipher(key(1));

    const first = cipher.encrypt(SETTINGS, ACME);
    const second = cipher.encrypt(SETTINGS, ACME);

    expect(first.subarray(1, 13)).not.toEqual(second.subarray(1, 13));
    expect(first).not.toEqual(second);
  });

  it('starts every blob with the version of the key that wrote it', () => {
    expect(new ProviderConfigCipher(key(7)).encrypt(SETTINGS, ACME)[0]).toBe(7);
  });

  it.each([
    ['another organization', { ...ACME, organizationId: '019ad000-0000-7000-8000-000000000b00' }],
    ['another channel', { ...ACME, channel: Channel.SMS }],
    ['another provider type', { ...ACME, type: 'mock_sms' }],
  ])('refuses a blob moved to %s', (_case, otherRow) => {
    const cipher = new ProviderConfigCipher(key(1));
    const blob = cipher.encrypt(SETTINGS, ACME);

    expectFailure(() => cipher.decrypt(blob, otherRow), 'authentication_failed');
  });

  it.each([
    ['the IV', 1],
    ['the tag', 13],
    ['the ciphertext', 29],
  ])('refuses a blob with one bit of %s changed', (_part, index) => {
    const cipher = new ProviderConfigCipher(key(1));
    const blob = cipher.encrypt(SETTINGS, ACME);
    blob[index] = (blob[index] ?? 0) ^ 1;

    expectFailure(() => cipher.decrypt(blob, ACME), 'authentication_failed');
  });

  it('refuses a blob encrypted with another key of the same version', () => {
    const blob = new ProviderConfigCipher(key(1)).encrypt(SETTINGS, ACME);

    expectFailure(
      () => new ProviderConfigCipher(key(1)).decrypt(blob, ACME),
      'authentication_failed',
    );
  });

  it('refuses a blob relabelled to another key version', () => {
    const v1 = key(1);
    const v2 = key(2);
    const blob = new ProviderConfigCipher(v1).encrypt(SETTINGS, ACME);
    blob[0] = 2;

    // Even if version 2 happened to be the same key, the version byte is covered by the tag.
    expectFailure(
      () => new ProviderConfigCipher(v2, [{ version: 1, key: v1.key }]).decrypt(blob, ACME),
      'authentication_failed',
    );
    expectFailure(
      () => new ProviderConfigCipher({ version: 2, key: v1.key }).decrypt(blob, ACME),
      'authentication_failed',
    );
  });

  it('after a rotation, writes with the new key and still reads rows of the old one', () => {
    const v1 = key(1);
    const v2 = key(2);
    const oldBlob = new ProviderConfigCipher(v1).encrypt(SETTINGS, ACME);

    const rotated = new ProviderConfigCipher(v2, [v1]);

    expect(rotated.decrypt(oldBlob, ACME)).toEqual(SETTINGS);
    expect(rotated.encrypt(SETTINGS, ACME)[0]).toBe(2);
  });

  it('names an unknown key version instead of trying the wrong key', () => {
    const blob = new ProviderConfigCipher(key(2)).encrypt(SETTINGS, ACME);

    expectFailure(
      () => new ProviderConfigCipher(key(1)).decrypt(blob, ACME),
      'unknown_key_version',
    );
  });

  it('refuses a blob too short to hold the header', () => {
    expectFailure(
      () => new ProviderConfigCipher(key(1)).decrypt(new Uint8Array(28), ACME),
      'malformed',
    );
  });

  it('refuses a valid blob whose content is not a settings object', () => {
    const cipher = new ProviderConfigCipher(key(1));
    // encrypt() only takes objects; this forges what a buggy writer might have stored.
    const blob = cipher.encrypt(['not', 'an', 'object'] as never, ACME);

    expectFailure(() => cipher.decrypt(blob, ACME), 'not_an_object');
  });

  it.each([
    ['a short key', { version: 1, key: new Uint8Array(16) }, [], 'must be 32 bytes'],
    ['version 0', { version: 0, key: new Uint8Array(32) }, [], 'must be 1-255'],
    ['version 256', { version: 256, key: new Uint8Array(32) }, [], 'must be 1-255'],
    [
      'a version twice',
      { version: 1, key: new Uint8Array(32) },
      [{ version: 1, key: new Uint8Array(32) }],
      'given twice',
    ],
  ])('refuses %s when built', (_case, current, previous, message) => {
    expect(() => new ProviderConfigCipher(current, previous)).toThrow(message);
  });

  it('never puts key material in an error message', () => {
    const shortKey = { version: 1, key: new Uint8Array(Buffer.from('0123456789abcdef')) };

    expect(() => new ProviderConfigCipher(shortKey)).toThrow(/^((?!0123456789abcdef).)*$/);
  });
});

describe('providerConfigKeySetting', () => {
  it('accepts the base64 of 32 bytes', () => {
    const value = randomBytes(32).toString('base64');

    expect(providerConfigKeySetting.parse(value)).toEqual(
      new Uint8Array(Buffer.from(value, 'base64')),
    );
  });

  it.each([
    ['16 bytes', randomBytes(16).toString('base64')],
    ['a passphrase', 'correct horse battery staple'],
    ['empty', ''],
  ])('refuses %s', (_case, value) => {
    expect(providerConfigKeySetting.safeParse(value).success).toBe(false);
  });
});
