import { describe, expect, it } from 'vitest';
import { InvalidDeliveryTransitionError } from './delivery-errors.js';
import { assertTransition, DeliveryStatus } from './delivery-status.js';

/**
 * The lifecycle exactly as plan Section 5.6 writes it, typed out again on purpose. If these
 * tests imported the table from the code, a wrong entry there would be "verified" against
 * itself and every test would still pass. Two copies that must agree catch the mistake.
 */
const PLAN_TRANSITIONS: Readonly<Record<DeliveryStatus, readonly DeliveryStatus[]>> = {
  SCHEDULED: ['PENDING', 'CANCELED'],
  PENDING: ['QUEUED', 'SUPPRESSED', 'CANCELED', 'PROCESSING'],
  QUEUED: ['PROCESSING'],
  PROCESSING: ['SENT', 'RETRY_WAITING', 'FAILED', 'DEAD_LETTER'],
  RETRY_WAITING: ['PROCESSING'],
  SENT: ['DELIVERED', 'FAILED'],
  DEAD_LETTER: ['QUEUED'],
  DELIVERED: [],
  FAILED: [],
  SUPPRESSED: [],
  CANCELED: [],
};

const ALL_STATUSES = Object.values(DeliveryStatus);

// Every (from, to) pair, 11 × 11 = 121, sorted into allowed and rejected. Testing every pair,
// not a few examples, is what makes "invalid transitions are impossible" a checked claim.
const allPairs = ALL_STATUSES.flatMap((from) => ALL_STATUSES.map((to) => ({ from, to })));
const allowedPairs = allPairs.filter(({ from, to }) => PLAN_TRANSITIONS[from].includes(to));
const rejectedPairs = allPairs.filter(({ from, to }) => !PLAN_TRANSITIONS[from].includes(to));

/** Runs `action` and returns what it threw. Fails the test if it threw nothing. */
function errorThrownBy(action: () => void): unknown {
  try {
    action();
  } catch (error) {
    return error;
  }
  throw new Error('Expected the action to throw, but it returned normally');
}

describe('delivery status transitions', () => {
  it.each(allowedPairs)('allows $from → $to', ({ from, to }) => {
    expect(() => {
      assertTransition(from, to);
    }).not.toThrow();
  });

  it.each(rejectedPairs)('rejects $from → $to', ({ from, to }) => {
    expect(() => {
      assertTransition(from, to);
    }).toThrow(InvalidDeliveryTransitionError);
  });

  it('reports the error code and both statuses when it rejects a transition', () => {
    const error = errorThrownBy(() => {
      assertTransition('SENT', 'QUEUED');
    });

    expect(error).toMatchObject({
      name: 'InvalidDeliveryTransitionError',
      code: 'delivery.invalid_transition',
      from: 'SENT',
      to: 'QUEUED',
    });
  });
});
