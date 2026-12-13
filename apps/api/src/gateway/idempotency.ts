/**
 * Idempotency at the edge: turns the `Idempotency-Key` header and the request body into the
 * IdempotencyRecord that core's SendNotification stores and compares (plan 7.2, M4 step 5).
 *
 *     @Post()
 *     send(@Idempotency() idempotency: IdempotencyRecord | null, @Body() body: unknown) { ... }
 *
 * Why this is the gateway's job (hard rule 3): reading a header and hashing raw HTTP bytes are
 * HTTP concerns. Core only gets "a key and a fingerprint, or null" and decides what they mean
 * (look up, insert, replay or refuse), so the same use case could serve a Kafka message later.
 *
 * The problem it solves: a client sends POST /v1/notifications, the network drops the answer,
 * and the client cannot tell whether the email went out. Retrying without a key may send it
 * twice. With a key, the retry gets the first answer instead of a second email.
 *
 * Why a FINGERPRINT as well as the key: the key finds the earlier request; the fingerprint
 * tells a retry (same body) from a client bug (one key reused for a different send). Core
 * refuses the second with 422 idempotency.key_reused instead of answering with the wrong
 * notification.
 */
import { createHash } from 'node:crypto';
import { createParamDecorator, type ExecutionContext } from '@nestjs/common';
import type { IdempotencyRecord } from '@notifyx/core';
import canonicalize from 'canonicalize';
import type { Request } from 'express';
import { HttpProblem } from '../http/problem.js';

export const IDEMPOTENCY_KEY_HEADER = 'Idempotency-Key';

/**
 * Set to `true` on an answer that repeats an earlier request: same 201 and body shape, so a
 * client that ignores the header still works, and a client that cares (logs, metrics) can tell.
 */
export const IDEMPOTENT_REPLAYED_HEADER = 'Idempotent-Replayed';

/**
 * 1 to 255 printable ASCII characters (space to tilde). Long enough for any UUID or
 * "order-42-shipped" style key, short enough that the unique index stays small. ASCII only
 * because HTTP header values are bytes: anything else arrives decoded differently by different
 * clients, and the "same" key would not match itself.
 */
const VALID_KEY = /^[\x20-\x7E]{1,255}$/;

const BAD_REQUEST = 400;

/** Reads one request's idempotency data. Pure apart from reading `request`, so it is unit-tested directly. */
export function readIdempotency(request: Request): IdempotencyRecord | null {
  // headersDistinct, not headers: Node JOINS repeated headers of unknown names with ", ", so two
  // headers "a" and "b" would look like one valid key "a, b". As an array, the repeat is visible.
  const values = request.headersDistinct[IDEMPOTENCY_KEY_HEADER.toLowerCase()];
  if (values === undefined) return null; // No header: the request is simply not idempotent.

  const key = values.length === 1 ? values[0] : undefined;
  if (key === undefined || !VALID_KEY.test(key)) {
    // Refused, not ignored: a client that sent a key expects protection. Silently sending
    // without it would let their retry send twice. Nothing is stored, so the key stays free.
    throw new HttpProblem(
      BAD_REQUEST,
      'idempotency.invalid_key',
      `Send one ${IDEMPOTENCY_KEY_HEADER} header of 1 to 255 printable ASCII characters`,
    );
  }
  return { key, requestFingerprint: fingerprintOf(request.body) };
}

/**
 * SHA-256 of the body's RFC 8785 canonical JSON (JCS): keys sorted, no whitespace, one way to
 * write each number and string. So `{"a":1,"b":2}` and `{ "b": 2, "a": 1 }` count as the same
 * request: a client library that reorders keys between a try and its retry is not punished
 * with a 422. Only the hash is stored; the payload itself is already in `notifications`.
 *
 * It hashes the RAW body, before validation: the fingerprint describes what the client sent.
 * canonicalize 5.1.0 walks with its own stack, not recursion (checked in its source), so a
 * body nested 40 000 levels deep cannot overflow the call stack here; validation then refuses it.
 */
function fingerprintOf(body: unknown): string {
  let canonical: string | undefined;
  try {
    // A body that is not JSON (no Content-Type: application/json) is undefined here; it gets a
    // fixed fingerprint, and validation refuses it right after.
    canonical = canonicalize(body ?? null);
  } catch {
    // Parsed JSON can only fail here one way: a string with a lone surrogate ("\ud800"), which
    // JSON allows but Unicode does not, so it has no canonical form. Without this catch the
    // throw reaches the error filter as a 500, for a request the client got wrong.
    throw new HttpProblem(BAD_REQUEST, 'request.invalid_body', 'The request body is invalid', [
      { pointer: '#', detail: 'Contains a string that is not valid Unicode (a lone surrogate)' },
    ]);
  }
  if (canonical === undefined) {
    throw new Error('canonicalize returned nothing for a parsed JSON body');
  }
  return createHash('sha256').update(canonical).digest('hex');
}

/** The decorator: hands a controller method the record readIdempotency built, or null. */
export const Idempotency = createParamDecorator(
  (_data: unknown, context: ExecutionContext): IdempotencyRecord | null =>
    readIdempotency(context.switchToHttp().getRequest<Request>()),
);
