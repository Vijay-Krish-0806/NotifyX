import type { Clock } from '@notifyx/core';

/**
 * The real time, for production. Tests pass a Clock that returns a fixed time instead, so a
 * rule that depends on time gives the same answer on every run.
 */
export class SystemClock implements Clock {
  now(): Date {
    return new Date();
  }
}
