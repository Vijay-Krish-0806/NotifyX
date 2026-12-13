import { describe, expect, it } from 'vitest';
import {
  toDeliveryEventId,
  toDeliveryId,
  toNotificationId,
  toOrganizationId,
  toTemplateVersionId,
} from '../shared/ids.js';
import { Channel } from './channel.js';
import { Delivery, type NewDelivery } from './delivery.js';
import { InvalidDeliveryTransitionError } from './delivery-errors.js';

// Fixed values instead of generated ones, so every run sees the same IDs and times.
const CREATED_AT = new Date('2026-11-29T10:00:00.000Z');
const QUEUED_AT = new Date('2026-11-29T10:00:05.000Z');
const SEND_AT = new Date('2026-12-01T09:00:00.000Z');

const NEW_EMAIL_DELIVERY: NewDelivery = {
  id: toDeliveryId('delivery-1'),
  organizationId: toOrganizationId('org-acme'),
  notificationId: toNotificationId('notification-1'),
  channel: Channel.EMAIL,
  templateVersionId: toTemplateVersionId('template-version-1'),
  scheduledAt: null,
};

const CREATED = { eventId: toDeliveryEventId('event-1'), at: CREATED_AT };
const QUEUE = { eventId: toDeliveryEventId('event-2'), reason: 'routed', at: QUEUED_AT };

function newPendingDelivery(): Delivery {
  return Delivery.create(NEW_EMAIL_DELIVERY, CREATED);
}

describe('Delivery.create', () => {
  it('starts a delivery without a send time as PENDING', () => {
    expect(newPendingDelivery().status).toBe('PENDING');
  });

  it('starts a delivery with a send time as SCHEDULED', () => {
    const delivery = Delivery.create({ ...NEW_EMAIL_DELIVERY, scheduledAt: SEND_AT }, CREATED);

    expect(delivery.status).toBe('SCHEDULED');
  });

  it('records the creation as the first timeline event, from no status', () => {
    expect(newPendingDelivery().unsavedEvents).toEqual([
      {
        id: 'event-1',
        organizationId: 'org-acme',
        deliveryId: 'delivery-1',
        fromStatus: null,
        toStatus: 'PENDING',
        reason: 'created',
        createdAt: CREATED_AT,
      },
    ]);
  });

  it('is unsaved, so the repository knows to insert it', () => {
    expect(newPendingDelivery().savedVersion).toBeNull();
  });
});

describe('Delivery.transitionTo', () => {
  it('changes the status and the updated time', () => {
    const delivery = newPendingDelivery();

    delivery.transitionTo('QUEUED', QUEUE);

    expect(delivery.snapshot()).toMatchObject({ status: 'QUEUED', updatedAt: QUEUED_AT });
  });

  it('records an event with both statuses and the reason', () => {
    const delivery = newPendingDelivery();

    delivery.transitionTo('QUEUED', QUEUE);

    expect(delivery.unsavedEvents.at(-1)).toEqual({
      id: 'event-2',
      organizationId: 'org-acme',
      deliveryId: 'delivery-1',
      fromStatus: 'PENDING',
      toStatus: 'QUEUED',
      reason: 'routed',
      createdAt: QUEUED_AT,
    });
  });

  it('throws on a move the lifecycle does not allow', () => {
    const delivery = newPendingDelivery();

    expect(() => {
      delivery.transitionTo('DELIVERED', QUEUE);
    }).toThrow(InvalidDeliveryTransitionError);
  });

  it('leaves the status and the events untouched when it rejects a move', () => {
    const delivery = newPendingDelivery();
    const before = { snapshot: delivery.snapshot(), events: delivery.unsavedEvents };

    expect(() => {
      delivery.transitionTo('DELIVERED', QUEUE);
    }).toThrow();

    expect({ snapshot: delivery.snapshot(), events: delivery.unsavedEvents }).toEqual(before);
  });
});

describe('Delivery error code', () => {
  const at = (second: number) => ({
    eventId: toDeliveryEventId(`event-${String(second)}`),
    reason: 'step',
    at: new Date(QUEUED_AT.getTime() + second * 1000),
  });

  function processing(): Delivery {
    const delivery = newPendingDelivery();
    delivery.transitionTo('PROCESSING', at(1));
    return delivery;
  }

  it('starts with no error code', () => {
    expect(newPendingDelivery().snapshot().errorCode).toBeNull();
  });

  it('keeps the code given with a move to FAILED', () => {
    const delivery = processing();

    delivery.transitionTo('FAILED', { ...at(2), errorCode: 'smtp_550' });

    expect(delivery.snapshot()).toMatchObject({ status: 'FAILED', errorCode: 'smtp_550' });
  });

  it.each(['FAILED', 'RETRY_WAITING', 'DEAD_LETTER'] as const)(
    'refuses a move to %s without a code, and changes nothing',
    (status) => {
      const delivery = processing();
      const before = delivery.snapshot();

      expect(() => {
        delivery.transitionTo(status, at(2));
      }).toThrow(`Moving to ${status} needs an error code`);
      expect(delivery.snapshot()).toEqual(before);
    },
  );

  it('refuses a code on a move to a status that is not a failure', () => {
    const delivery = processing();

    expect(() => {
      delivery.transitionTo('SENT', { ...at(2), errorCode: 'smtp_550' });
    }).toThrow("Moving to SENT takes no error code (got 'smtp_550')");
  });

  it('clears the code when the delivery leaves a failure status', () => {
    const delivery = processing();
    delivery.transitionTo('RETRY_WAITING', { ...at(2), errorCode: 'timeout' });

    delivery.transitionTo('PROCESSING', at(3));

    expect(delivery.snapshot().errorCode).toBeNull();
  });
});

describe('Delivery saving', () => {
  it('after markSaved, expects the version just written and has no unsaved events', () => {
    const delivery = newPendingDelivery();
    delivery.transitionTo('QUEUED', QUEUE);

    delivery.markSaved(1);

    expect({ saved: delivery.savedVersion, events: delivery.unsavedEvents }).toEqual({
      saved: 1,
      events: [],
    });
  });

  it('keeps only events recorded after the last save', () => {
    const delivery = newPendingDelivery();
    delivery.markSaved(1);

    delivery.transitionTo('QUEUED', QUEUE);

    expect(delivery.unsavedEvents.map((event) => event.id)).toEqual(['event-2']);
  });

  it('restores a stored delivery at its stored version, with nothing to write', () => {
    const stored = newPendingDelivery().snapshot();

    const restored = Delivery.restore(stored, 3);

    expect({ saved: restored.savedVersion, events: restored.unsavedEvents }).toEqual({
      saved: 3,
      events: [],
    });
  });
});

describe('Delivery state protection', () => {
  it('cannot be changed through a snapshot', () => {
    const delivery = newPendingDelivery();
    const snapshot = delivery.snapshot() as { status: string };

    snapshot.status = 'DELIVERED';

    expect(delivery.status).toBe('PENDING');
  });

  it('cannot be changed through the unsaved events list', () => {
    const delivery = newPendingDelivery();
    const events = delivery.unsavedEvents as unknown[];

    events.length = 0;

    expect(delivery.unsavedEvents).toHaveLength(1);
  });
});

describe('Delivery.assignProvider', () => {
  const PROCESS = { eventId: toDeliveryEventId('event-2'), reason: 'sending', at: QUEUED_AT };

  it('records the provider while PROCESSING, without a timeline event', () => {
    const delivery = newPendingDelivery();
    delivery.transitionTo('PROCESSING', PROCESS);

    delivery.assignProvider('smtp');

    expect(delivery.snapshot().provider).toBe('smtp');
    expect(delivery.unsavedEvents).toHaveLength(2);
  });

  it('refuses outside PROCESSING: no provider was asked yet', () => {
    const delivery = newPendingDelivery();

    expect(() => {
      delivery.assignProvider('smtp');
    }).toThrow('A provider can only be assigned while PROCESSING, not PENDING');
    expect(delivery.snapshot().provider).toBeNull();
  });
});
