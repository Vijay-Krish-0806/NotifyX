/**
 * The SIGTERM drain, tested by asking Nest to shut down as if SIGTERM had arrived.
 * (Sending a real SIGTERM is not possible on Windows, where Node terminates the process at
 * once; in Linux containers the real signal follows exactly this path.)
 */
import { NestApplicationContext } from '@nestjs/core';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createTestApp } from './test-app.js';

const DRAIN_MS = 500;

describe('shutdown drain', () => {
  it('reports 503 "shutting_down" on readiness while still serving requests', async () => {
    const { app } = await createTestApp({ shutdownDrainMs: DRAIN_MS });
    const server = app.getHttpServer();

    // The INestApplication interface types close() without arguments, but the concrete class
    // (public in @nestjs/core) accepts the signal name, which is what Terminus checks for.
    if (!(app instanceof NestApplicationContext)) throw new Error('Expected a Nest application');
    // Start shutting down, but don't wait: the drain keeps the server up for DRAIN_MS.
    const closing = app.close('SIGTERM');

    const readiness = await request(server).get('/health/ready');
    const liveness = await request(server).get('/health/live');

    // The load balancer sees this and stops routing new traffic here...
    expect(readiness.status).toBe(503);
    expect(readiness.body).toMatchObject({ status: 'shutting_down' });
    // ...while requests that still arrive are answered, not dropped. Liveness stays 200:
    // the process is fine, it is leaving on purpose, so it must not be restarted.
    expect(liveness.status).toBe(200);
    // Clients are told not to reuse this connection for their next request.
    expect(liveness.headers.connection).toBe('close');

    await closing;
  });
});
