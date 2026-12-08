import { describe, expect, it } from 'vitest';
import { ApiError, fieldPathFromPointer } from './api-error';

function problemResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/problem+json' },
  });
}

describe('ApiError.from', () => {
  it('reads the detail, code, request ID and field errors of a problem', async () => {
    const error = await ApiError.from(
      problemResponse(400, {
        type: 'about:blank',
        title: 'Bad Request',
        status: 400,
        detail: 'The request body is invalid',
        code: 'request.invalid_body',
        requestId: 'req-1',
        errors: [{ pointer: '#/password', detail: 'Must be at least 15 characters' }],
      }),
    );

    expect(error.status).toBe(400);
    expect(error.message).toBe('The request body is invalid');
    expect(error.code).toBe('request.invalid_body');
    expect(error.requestId).toBe('req-1');
    expect(error.issues).toEqual([{ path: 'password', message: 'Must be at least 15 characters' }]);
  });

  it('falls back to the status when the body is not JSON (a proxy’s HTML page)', async () => {
    const error = await ApiError.from(new Response('<html>Bad gateway</html>', { status: 502 }));

    expect(error.message).toBe('HTTP 502');
    expect(error.code).toBeUndefined();
    expect(error.issues).toEqual([]);
  });
});

describe('fieldPathFromPointer', () => {
  it('turns the whole-body pointer "#" into the empty path', () => {
    expect(fieldPathFromPointer('#')).toBe('');
  });

  it('turns a nested pointer into a dotted field path', () => {
    expect(fieldPathFromPointer('#/profile/color')).toBe('profile.color');
  });

  it('undoes JSON Pointer escaping', () => {
    expect(fieldPathFromPointer('#/a~1b/c~0d')).toBe('a/b.c~d');
  });
});
