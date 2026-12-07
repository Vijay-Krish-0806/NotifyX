/**
 * The API's last line of error handling: every exception that leaves a route, guard or the
 * framework itself ends here and becomes one application/problem+json response (see problem.ts).
 *
 * Pattern: exception translation at the boundary. Code deeper in the app throws errors that
 * mean something in ITS world (a DomainError in core, an HttpProblem in a controller). Only this
 * one place knows how each kind looks on the wire, so the format cannot drift endpoint by
 * endpoint, and core never learns what HTTP is.
 *
 * @Catch() with no arguments: catch everything, including plain Errors. Registered globally
 * (APP_FILTER in app.module.ts), so it covers every route, plus "no such route" 404s.
 * A filter on a controller or method wins over this one (Nest tries method, then controller,
 * then global, and uses the first that matches); readiness uses that to keep Terminus's format.
 *
 * Four kinds of error, four translations:
 *   HttpProblem    -> its own status, code and detail            (we chose the answer)
 *   DomainError    -> status from DOMAIN_ERROR_STATUSES, its code (a business rule said no)
 *   HttpException  -> its status, a generic code                  (the framework said no:
 *                                                                   unknown route, bad JSON)
 *   anything else  -> 500 'internal_error', logged, details hidden (a bug or an outage)
 */
import { type ArgumentsHost, Catch, type ExceptionFilter } from '@nestjs/common';
// HttpException is banned for THROWING (no stable code). This file only recognizes the ones the
// framework throws, to translate them. A one-name import, so the exemption covers only this name.
// eslint-disable-next-line @typescript-eslint/no-restricted-imports
import { HttpException } from '@nestjs/common';
import { DomainError } from '@notifyx/core';
import type { Request, Response } from 'express';
import { InjectPinoLogger, PinoLogger } from 'nestjs-pino';
import { REQUEST_ID_HEADER } from '../logging/logger-params.js';
import { DOMAIN_ERROR_STATUSES } from './domain-error-statuses.js';
import {
  HttpProblem,
  PROBLEM_CONTENT_TYPE,
  type ProblemDetails,
  type ProblemFieldError,
  statusTitle,
} from './problem.js';

const INTERNAL_SERVER_ERROR = 500;
const NOT_FOUND = 404;
const PAYLOAD_TOO_LARGE = 413;
const BAD_REQUEST = 400;

/** What the caller is told about an unexpected failure: nothing that helps an attacker. */
const INTERNAL_ERROR_DETAIL = 'An unexpected error occurred. Quote the requestId if you report it.';

/**
 * Codes and details for errors the FRAMEWORK raises before our code runs. Their own messages are
 * replaced on purpose: a JSON parser's message ("Unexpected token } in JSON at position 10")
 * describes the parser's internals, and the parser could change its wording in any release.
 */
const FRAMEWORK_PROBLEMS: Readonly<Record<number, { code: string; detail: string }>> = {
  [BAD_REQUEST]: {
    code: 'request.malformed',
    detail: 'The request could not be read. Is the body valid JSON?',
  },
  [NOT_FOUND]: { code: 'route.not_found', detail: 'No endpoint matches this method and path' },
  [PAYLOAD_TOO_LARGE]: { code: 'request.too_large', detail: 'The request body is too large' },
};

/** The parts of a response that depend on the error; the filter adds title and requestId. */
interface Translation {
  readonly status: number;
  readonly code: string;
  readonly detail: string;
  readonly errors?: readonly ProblemFieldError[];
}

@Catch()
export class ProblemDetailsFilter implements ExceptionFilter {
  constructor(@InjectPinoLogger(ProblemDetailsFilter.name) private readonly logger: PinoLogger) {}

  catch(exception: unknown, host: ArgumentsHost): void {
    const http = host.switchToHttp();
    const request = http.getRequest<Request>();
    const response = http.getResponse<Response>();

    // A route that already started streaming its answer cannot switch to an error body: the
    // status line is gone. All we can do is make sure the failure is in the logs. Checked before
    // translating, which would log an unexpected error a second time.
    if (response.headersSent) {
      this.logger.error({ err: exception }, 'Error after the response was sent');
      return;
    }

    const translation = this.translate(exception, request);

    const body: ProblemDetails = {
      type: 'about:blank',
      title: statusTitle(translation.status),
      status: translation.status,
      detail: translation.detail,
      code: translation.code,
      // Set on the response by the request logger (logger-params.ts genReqId) for EVERY request,
      // before any route runs, so it is there even for a 404 on an unknown path.
      requestId: String(response.getHeader(REQUEST_ID_HEADER) ?? ''),
      ...(translation.errors === undefined ? {} : { errors: translation.errors }),
    };

    // Content-Type is set first because Express's res.json() keeps a Content-Type that is
    // already there (checked in express 5.3.0) and would otherwise send plain application/json.
    // Headers set earlier, such as the guard's WWW-Authenticate on a 401, stay on the response.
    response.status(translation.status).type(PROBLEM_CONTENT_TYPE).json(body);
  }

  private translate(exception: unknown, request: Request): Translation {
    if (exception instanceof HttpProblem) {
      const { status, code, detail, errors } = exception;
      return errors === undefined ? { status, code, detail } : { status, code, detail, errors };
    }

    if (exception instanceof DomainError) {
      const status = DOMAIN_ERROR_STATUSES[exception.code];
      if (status !== undefined) {
        // Domain messages are written to be safe to show: no personal data, no internals
        // (see EmailAlreadyRegisteredError). Only MAPPED errors reach the caller this way.
        return { status, code: exception.code, detail: exception.message };
      }
      return this.internalError(exception, request, 'Domain error with no HTTP status mapping');
    }

    if (exception instanceof HttpException) {
      const status = exception.getStatus();
      if (status >= INTERNAL_SERVER_ERROR) {
        return this.internalError(exception, request, 'Framework raised a server error');
      }
      const known = FRAMEWORK_PROBLEMS[status];
      return known === undefined
        ? { status, code: 'request.rejected', detail: statusTitle(status) }
        : { status, ...known };
    }

    return this.internalError(exception, request, 'Unhandled error');
  }

  /**
   * The full error goes to the log (with the request ID pino adds to every line), and the
   * caller gets only the generic 500. Logged at error level: every one of these is either a bug
   * or a dependency failing, and someone should look.
   */
  private internalError(exception: unknown, request: Request, message: string): Translation {
    this.logger.error({ err: exception, method: request.method, path: request.path }, message);
    return { status: INTERNAL_SERVER_ERROR, code: 'internal_error', detail: INTERNAL_ERROR_DETAIL };
  }
}
