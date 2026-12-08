import type { ArgumentsHost } from '@nestjs/common';
// The filter's input includes the framework's own exceptions, so the test must create one.
// eslint-disable-next-line @typescript-eslint/no-restricted-imports
import { NotFoundException, PayloadTooLargeException } from '@nestjs/common';
import { DomainError, EmailAlreadyRegisteredError } from '@notifyx/core';
import type { PinoLogger } from 'nestjs-pino';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ProblemDetailsFilter } from './problem-details.filter.js';
import { HttpProblem, toJsonPointer } from './problem.js';

const REQUEST_ID = 'req-123';

/** A domain error the HTTP edge has no status for: reaching HTTP means a bug. */
class UnmappedDomainError extends DomainError {
  override readonly code = 'test.unmapped';
  constructor() {
    super('internal state of delivery d-1 at version 7');
  }
}

/** Records what the filter wrote, like an Express response would receive it. */
function fakeResponse(options: { headersSent?: boolean } = {}) {
  const written: { status?: number; type?: string; body?: unknown } = {};
  const response = {
    headersSent: options.headersSent ?? false,
    getHeader: (name: string) => (name === 'x-request-id' ? REQUEST_ID : undefined),
    status(status: number) {
      written.status = status;
      return response;
    },
    type(type: string) {
      written.type = type;
      return response;
    },
    json(body: unknown) {
      written.body = body;
      return response;
    },
  };
  return { response, written };
}

function hostFor(response: object): ArgumentsHost {
  const request = { method: 'POST', path: '/v1/things' };
  return {
    switchToHttp: () => ({ getRequest: () => request, getResponse: () => response }),
  } as unknown as ArgumentsHost;
}

describe('ProblemDetailsFilter', () => {
  const error = vi.fn();
  let filter: ProblemDetailsFilter;

  beforeEach(() => {
    error.mockReset();
    filter = new ProblemDetailsFilter({ error } as unknown as PinoLogger);
  });

  function handle(exception: unknown) {
    const { response, written } = fakeResponse();
    filter.catch(exception, hostFor(response));
    return written;
  }

  it('sends an HttpProblem with its own status, code, detail and field errors', () => {
    const written = handle(
      new HttpProblem(400, 'request.invalid_body', 'The request body is invalid', [
        { pointer: '#/name', detail: 'Required' },
      ]),
    );

    expect(written.status).toBe(400);
    expect(written.type).toBe('application/problem+json');
    expect(written.body).toEqual({
      type: 'about:blank',
      title: 'Bad Request',
      status: 400,
      detail: 'The request body is invalid',
      code: 'request.invalid_body',
      requestId: REQUEST_ID,
      errors: [{ pointer: '#/name', detail: 'Required' }],
    });
  });

  it('leaves out the errors member when a problem has no field errors', () => {
    const written = handle(new HttpProblem(404, 'api_key.not_found', 'API key not found'));

    expect(written.body).not.toHaveProperty('errors');
  });

  it('maps a domain error the edge knows to its status, keeping the domain code', () => {
    const written = handle(new EmailAlreadyRegisteredError());

    expect(written.status).toBe(409);
    expect(written.body).toMatchObject({
      title: 'Conflict',
      code: 'account.email_already_registered',
      detail: 'A member with this email already exists',
    });
    expect(error).not.toHaveBeenCalled();
  });

  it('answers 500 for a domain error with no mapping, and logs it', () => {
    const written = handle(new UnmappedDomainError());

    expect(written.status).toBe(500);
    expect(written.body).toMatchObject({ code: 'internal_error' });
    expect(JSON.stringify(written.body)).not.toContain('version 7');
    expect(error).toHaveBeenCalledOnce();
  });

  it('hides an unexpected error from the caller and logs the real one', () => {
    const cause = new Error('connect ECONNREFUSED 10.0.0.5:5432 password=hunter2');

    const written = handle(cause);

    expect(written.status).toBe(500);
    expect(written.body).toMatchObject({ title: 'Internal Server Error', code: 'internal_error' });
    expect(JSON.stringify(written.body)).not.toMatch(/ECONNREFUSED|10\.0\.0\.5|hunter2/);
    expect(error).toHaveBeenCalledWith(
      expect.objectContaining({ err: cause, method: 'POST', path: '/v1/things' }),
      'Unhandled error',
    );
  });

  it('gives a framework 404 a stable code instead of the framework text', () => {
    const written = handle(new NotFoundException('Cannot GET /nope'));

    expect(written.status).toBe(404);
    expect(written.body).toMatchObject({ code: 'route.not_found' });
    expect(JSON.stringify(written.body)).not.toContain('Cannot GET');
  });

  it('keeps the status of a framework rejection it has no specific code for', () => {
    const written = handle(new PayloadTooLargeException());

    expect(written.status).toBe(413);
    expect(written.body).toMatchObject({ code: 'request.too_large' });
  });

  it('only logs when the response has already started', () => {
    const { response, written } = fakeResponse({ headersSent: true });

    filter.catch(new Error('stream broke'), hostFor(response));

    expect(written.status).toBeUndefined();
    expect(error).toHaveBeenCalledOnce();
  });
});

describe('toJsonPointer', () => {
  it('points at a nested field', () => {
    expect(toJsonPointer(['profile', 'color'])).toBe('#/profile/color');
  });

  it('points at an array element by index', () => {
    expect(toJsonPointer(['channels', 1])).toBe('#/channels/1');
  });

  it('points at the whole body with "#", not "#/" (a key named "")', () => {
    expect(toJsonPointer([])).toBe('#');
  });

  it('escapes "~" and "/" in keys so the pointer cannot point elsewhere', () => {
    expect(toJsonPointer(['a/b', 'c~d'])).toBe('#/a~1b/c~0d');
  });
});
