import { randomUUID } from 'node:crypto';
import type { Params } from 'nestjs-pino';
import type { AppConfig } from '../config/config.schema.js';
import { LIVENESS_PATH } from '../health/health.controller.js';

export const REQUEST_ID_HEADER = 'x-request-id';
const CLIENT_ERROR_STATUS = 400;
const SERVER_ERROR_STATUS = 500;

// A caller-supplied ID is reused only if it is short and plain. Anything else (newlines,
// quotes, kilobytes of text) could forge or bloat log lines, so it is replaced.
const SAFE_REQUEST_ID = /^[A-Za-z0-9-]{1,128}$/;

export function resolveRequestId(incoming: string | string[] | undefined): string {
  return typeof incoming === 'string' && SAFE_REQUEST_ID.test(incoming) ? incoming : randomUUID();
}

export function buildLoggerParams(config: AppConfig): Params {
  return {
    pinoHttp: {
      level: config.log.level,
      genReqId: (request, response) => {
        const requestId = resolveRequestId(request.headers[REQUEST_ID_HEADER]);
        response.setHeader(REQUEST_ID_HEADER, requestId);
        return requestId;
      },
      // Hard rule 6: credentials never reach the logs.
      redact: [
        'req.headers.authorization',
        'req.headers.cookie',
        'req.headers["x-api-key"]',
        'res.headers["set-cookie"]',
      ],
      // Failures stand out by level, so "level >= warn" finds every failed request.
      customLogLevel: (_request, response, error) => {
        if (error !== undefined || response.statusCode >= SERVER_ERROR_STATUS) return 'error';
        if (response.statusCode >= CLIENT_ERROR_STATUS) return 'warn';
        return 'info';
      },
      // Orchestrators probe liveness every few seconds; logging each probe is noise.
      autoLogging: { ignore: (request) => request.url === LIVENESS_PATH },
    },
  };
}
