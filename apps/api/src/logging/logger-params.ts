/**
 * Structured request logging with pino (through nestjs-pino and pino-http).
 *
 * Structured: each log line is one JSON object with named fields, for example
 *   {"level":30,"req":{"id":"9b1c...","method":"GET","url":"/x"},"res":{"statusCode":200},...}
 * A log platform can then filter on fields ("all lines with req.id = 9b1c...", "level >= 40")
 * instead of parsing free text with fragile patterns.
 *
 * Request ID (correlation ID): under load, the lines of 50 concurrent requests interleave.
 * Every line written while handling one request carries the same ID, so filtering on it
 * turns the mixed stream back into the story of one request. The ID is also returned to the
 * caller: when a customer reports a failure, the ID from their response is the exact key to
 * search for. In M5 the same ID travels into Kafka message headers, so worker logs match too.
 *
 * How other code gets the ID without passing it around: nestjs-pino stores the per-request
 * logger in AsyncLocalStorage, Node's request-scoped context that stays available across
 * every `await` of one request. Any injected logger then adds the request ID by itself.
 */
import { randomUUID } from 'node:crypto';
import type { Params } from 'nestjs-pino';
import type { AppConfig } from '../config/config.schema.js';
import { LIVENESS_PATH, READINESS_PATH } from '../health/health.controller.js';

export const REQUEST_ID_HEADER = 'x-request-id';
const CLIENT_ERROR_STATUS = 400;
const SERVER_ERROR_STATUS = 500;
const PROBE_PATHS: ReadonlySet<string> = new Set([LIVENESS_PATH, READINESS_PATH]);

/**
 * When a caller sends its own x-request-id, we reuse it so their logs and ours share one ID.
 * But the header is untrusted input that ends up in every log line, so it must be short and
 * plain. Rejected examples:
 *   - 5,000 characters: bloats every log line of the request and the storage bill.
 *   - spaces or quotes: break the ID when it is pasted into search queries, URLs or headers.
 *   - newlines: in plain-text logs they can forge fake log lines ("log injection", CWE-117).
 *     JSON escapes them, but we don't rely on the output format to make input safe.
 * Anything that doesn't match gets a fresh UUID instead.
 */
const SAFE_REQUEST_ID = /^[A-Za-z0-9-]{1,128}$/;

export function resolveRequestId(incoming: string | string[] | undefined): string {
  // A header sent twice arrives as string[]; that is not a single valid ID, so replace it.
  return typeof incoming === 'string' && SAFE_REQUEST_ID.test(incoming) ? incoming : randomUUID();
}

export function buildLoggerParams(config: AppConfig): Params {
  return {
    pinoHttp: {
      // Lines below this level are dropped. Configurable, so production can run at 'info'
      // and one environment can switch to 'debug' without a code change.
      level: config.log.level,
      // Added to every line, so API and worker logs can be told apart once they share a store.
      name: 'notifyx-api',

      // Called once per request, before the handler runs. The returned value becomes req.id
      // on every log line of the request; we also send it back as a response header.
      genReqId: (request, response) => {
        const requestId = resolveRequestId(request.headers[REQUEST_ID_HEADER]);
        response.setHeader(REQUEST_ID_HEADER, requestId);
        return requestId;
      },

      // Hard rule 6: credentials never reach the logs. Request logging records headers by
      // default, so without this every bearer token and session cookie would sit in log
      // storage for months. Matching values are replaced with "[Redacted]".
      redact: [
        'req.headers.authorization',
        'req.headers.cookie',
        'req.headers["x-api-key"]',
        'res.headers["set-cookie"]',
      ],

      // Failures stand out by level, so a single filter "level >= warn" lists every request
      // that went wrong: 5xx (our fault) -> error, 4xx (caller's fault) -> warn.
      customLogLevel: (_request, response, error) => {
        if (error !== undefined || response.statusCode >= SERVER_ERROR_STATUS) return 'error';
        if (response.statusCode >= CLIENT_ERROR_STATUS) return 'warn';
        return 'info';
      },

      // Orchestrators call the health probes every few seconds on every instance. A probe
      // every 10s on 20 instances is over 170,000 identical lines a day, burying the useful
      // ones. Readiness failures are still logged, once per state change, by DependencyChecks.
      autoLogging: {
        ignore: (request) => request.url !== undefined && PROBE_PATHS.has(request.url),
      },
    },
  };
}
