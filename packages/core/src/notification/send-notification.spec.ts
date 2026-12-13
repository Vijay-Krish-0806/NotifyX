/**
 * SendNotification on in-memory fakes: the order of the steps, what is stored, and every way a
 * channel can end. The fakes are deliberately small; the Prisma side is tested in
 * infrastructure, and the HTTP side in the API's e2e tests.
 */
import { describe, expect, it } from 'vitest';
import { normalizeEmail } from '../account/email-address.js';
import { Channel } from '../delivery/channel.js';
import { Delivery, type DeliveryEvent, type DeliverySnapshot } from '../delivery/delivery.js';
import type { DeliveryAttempt } from '../delivery/delivery-attempt.js';
import type { EndUser } from '../end-user/end-user.js';
import type {
  NotificationProvider,
  OutboundMessage,
  SendResult,
} from '../ports/notification-provider.js';
import type { ProviderResolution, ProviderResolver } from '../ports/provider-resolver.js';
import type { TemplateRenderer } from '../ports/template-renderer.js';
import type { TransactionalRepositories, UnitOfWork } from '../ports/unit-of-work.js';
import { toEndUserId, toOrganizationId, toTemplateId, toTemplateVersionId } from '../shared/ids.js';
import type { TemplateWithVersion } from '../template/template.js';
import type { Notification } from './notification.js';
import {
  IdempotencyKeyReusedError,
  NoTemplatesForEventError,
  UnknownRecipientError,
} from './notification-errors.js';
import { SendNotification, type SendNotificationCommand } from './send-notification.js';

const acme = toOrganizationId('org-acme');
const START = Date.parse('2026-12-10T10:00:00.000Z');

const asha: EndUser = {
  id: toEndUserId('eu-asha'),
  organizationId: acme,
  externalId: 'user-42',
  email: normalizeEmail('asha@example.com'),
  phone: '+15550000042',
  locale: null,
  timezone: null,
  createdAt: new Date(START),
};
const ravi: EndUser = { ...asha, id: toEndUserId('eu-ravi'), externalId: 'user-43', phone: null };

function template(channel: Channel, subject: string | null, body: string): TemplateWithVersion {
  const templateId = toTemplateId(`tpl-${channel}`);
  return {
    template: {
      id: templateId,
      organizationId: acme,
      key: 'order-shipped',
      channel,
      category: null,
      currentVersion: 3,
      createdAt: new Date(START),
    },
    version: {
      id: toTemplateVersionId(`tplv-${channel}-3`),
      organizationId: acme,
      templateId,
      version: 3,
      subject,
      body,
      createdAt: new Date(START),
    },
  };
}

const emailTemplate = template(Channel.EMAIL, 'Order {{orderId}}', '<p>Hi {{name}}</p>');
const smsTemplate = template(Channel.SMS, null, 'Order {{orderId}} shipped');

/** Replaces {{name}} with the payload's value; reports absent names as missing. */
const renderer: TemplateRenderer = {
  syntaxError: () => undefined,
  render: (source, variables) => {
    const missingVariables: string[] = [];
    const text = source.replace(/\{\{(\w+)\}\}/g, (_tag, name: string) => {
      const value = variables[name];
      if (typeof value !== 'string') {
        missingVariables.push(name);
        return '';
      }
      return value;
    });
    return { text, missingVariables };
  },
};

/** The store, plus a flag that is true only while a transaction is open. */
class FakeUnitOfWork implements UnitOfWork {
  inTransaction = false;
  transactions = 0;
  readonly endUsers: EndUser[] = [asha, ravi];
  readonly templates: TemplateWithVersion[] = [emailTemplate, smsTemplate];
  readonly notifications: Notification[] = [];
  readonly deliveries = new Map<string, DeliverySnapshot>();
  readonly events: DeliveryEvent[] = [];
  readonly attempts: DeliveryAttempt[] = [];
  /**
   * Simulates the race: the next key lookup finds nothing, as if the other request had not
   * committed yet, so only the insert can notice the key is taken.
   */
  missNextKeyLookup = false;

  async run<Result>(
    work: (repositories: TransactionalRepositories) => Promise<Result>,
  ): Promise<Result> {
    this.inTransaction = true;
    this.transactions += 1;
    try {
      return await work(this.repositories());
    } finally {
      this.inTransaction = false;
    }
  }

  private repositories(): TransactionalRepositories {
    const used: Pick<
      TransactionalRepositories,
      'endUsers' | 'templates' | 'notifications' | 'deliveries' | 'deliveryAttempts'
    > = {
      endUsers: {
        findByExternalId: (organizationId, externalId) =>
          Promise.resolve(
            this.endUsers.find(
              (user) => user.organizationId === organizationId && user.externalId === externalId,
            ),
          ),
        upsert: unsupported,
        remove: unsupported,
      },
      templates: {
        findCurrentForEvent: (organizationId, key) =>
          Promise.resolve(
            this.templates.filter(
              ({ template: t }) => t.organizationId === organizationId && t.key === key,
            ),
          ),
        add: unsupported,
        addVersion: unsupported,
        findById: unsupported,
        list: unsupported,
        findVersion: unsupported,
        listVersions: unsupported,
        remove: unsupported,
      },
      notifications: {
        // Like the unique (organization_id, idempotency_key): a taken key writes nothing.
        add: (notification) => {
          const key = notification.idempotency?.key;
          if (key !== undefined && this.findByKey(notification.organizationId, key)) {
            return Promise.resolve('idempotency_key_taken');
          }
          this.notifications.push(notification);
          return Promise.resolve('added');
        },
        findByIdempotencyKey: (organizationId, key) => {
          if (this.missNextKeyLookup) {
            this.missNextKeyLookup = false;
            return Promise.resolve(undefined);
          }
          return Promise.resolve(this.findByKey(organizationId, key));
        },
        findById: unsupported,
      },
      deliveries: {
        save: (delivery: Delivery) => {
          this.deliveries.set(delivery.id, delivery.snapshot());
          this.events.push(...delivery.unsavedEvents);
          delivery.markSaved((delivery.savedVersion ?? 0) + 1);
          return Promise.resolve();
        },
        findById: unsupported,
        // Insertion order is channel order here: the templates are listed email, then sms.
        findByNotification: (organizationId, notificationId) =>
          Promise.resolve(
            [...this.deliveries.values()]
              .filter(
                (d) => d.organizationId === organizationId && d.notificationId === notificationId,
              )
              .map((snapshot) => Delivery.restore(snapshot, 1)),
          ),
      },
      deliveryAttempts: {
        add: (attempt) => {
          this.attempts.push(attempt);
          return Promise.resolve();
        },
      },
    };
    // The use case touches only the repositories above; any other would be a bug here.
    return used as TransactionalRepositories;
  }

  private findByKey(organizationId: string, key: string): Notification | undefined {
    return this.notifications.find(
      (n) => n.organizationId === organizationId && n.idempotency?.key === key,
    );
  }
}

function unsupported(): Promise<never> {
  return Promise.reject(new Error('not used by SendNotification'));
}

/** A provider that answers `result` and remembers each message and whether a tx was open. */
class FakeProvider implements NotificationProvider {
  readonly sent: { message: OutboundMessage; inTransaction: boolean }[] = [];
  constructor(
    readonly name: string,
    readonly channel: Channel,
    private readonly unitOfWork: FakeUnitOfWork,
    private readonly result: SendResult = { ok: true, providerMessageId: 'msg-1' },
  ) {}

  send(message: OutboundMessage): Promise<SendResult> {
    this.sent.push({ message, inTransaction: this.unitOfWork.inTransaction });
    return Promise.resolve(this.result);
  }
}

function setUp(options: { emailResult?: SendResult; sms?: ProviderResolution } = {}) {
  const unitOfWork = new FakeUnitOfWork();
  const email = new FakeProvider('fake_email', Channel.EMAIL, unitOfWork, options.emailResult);
  const sms = new FakeProvider('fake_sms', Channel.SMS, unitOfWork);
  const resolved: Channel[] = [];
  const providers: ProviderResolver = {
    resolve: (_organizationId, channel) => {
      resolved.push(channel);
      if (channel === Channel.SMS && options.sms) return Promise.resolve(options.sms);
      return Promise.resolve({ ok: true, provider: channel === Channel.EMAIL ? email : sms });
    },
  };
  let nextId = 0;
  let tick = 0;
  const useCase = new SendNotification({
    unitOfWork,
    providers,
    renderer,
    ids: { newId: () => `id-${String((nextId += 1))}` },
    // Every read of the clock is 25 ms after the previous one, so latency is predictable.
    clock: { now: () => new Date(START + 25 * tick++) },
  });
  return { useCase, unitOfWork, email, sms, resolved };
}

const command: SendNotificationCommand = {
  organizationId: acme,
  to: 'user-42',
  event: 'order-shipped',
  payload: { orderId: 'A-42', name: 'Asha' },
  idempotency: null,
};

const keyed = (requestFingerprint = 'fp-1') => ({
  ...command,
  idempotency: { key: 'order-42-shipped', requestFingerprint },
});

describe('SendNotification', () => {
  it('stores the notification, sends every channel with a template, and records it all', async () => {
    const { useCase, unitOfWork, email, sms } = setUp();

    const result = await useCase.execute(command);

    expect(result.deliveries).toEqual([
      expect.objectContaining({ channel: 'email', status: 'SENT', provider: 'fake_email' }),
      expect.objectContaining({ channel: 'sms', status: 'SENT', provider: 'fake_sms' }),
    ]);
    expect(unitOfWork.notifications).toEqual([result.notification]);
    expect(result.notification).toMatchObject({ endUserId: asha.id, payload: command.payload });
    expect(email.sent.map(({ message }) => message)).toEqual([
      {
        deliveryId: result.deliveries[0]?.id,
        channel: 'email',
        to: 'asha@example.com',
        subject: 'Order A-42',
        body: '<p>Hi Asha</p>',
      },
    ]);
    expect(sms.sent[0]?.message).toMatchObject({ to: '+15550000042', subject: null });
    // The rendered version is the one the delivery records.
    expect([...unitOfWork.deliveries.values()]).toEqual([
      expect.objectContaining({ templateVersionId: 'tplv-email-3', provider: 'fake_email' }),
      expect.objectContaining({ templateVersionId: 'tplv-sms-3', provider: 'fake_sms' }),
    ]);
  });

  it('never calls a provider while a transaction is open', async () => {
    const { useCase, email, sms } = setUp();

    await useCase.execute(command);

    expect([...email.sent, ...sms.sent].map(({ inTransaction }) => inTransaction)).toEqual([
      false,
      false,
    ]);
  });

  it('writes the whole timeline: created, PROCESSING, then the outcome', async () => {
    const { useCase, unitOfWork } = setUp();

    const result = await useCase.execute({ ...command, channels: [Channel.EMAIL] });

    const deliveryId = result.deliveries[0]?.id;
    expect(
      unitOfWork.events
        .filter((event) => event.deliveryId === deliveryId)
        .map(({ fromStatus, toStatus, reason }) => ({ fromStatus, toStatus, reason })),
    ).toEqual([
      { fromStatus: null, toStatus: 'PENDING', reason: 'created' },
      { fromStatus: 'PENDING', toStatus: 'PROCESSING', reason: 'sending now (synchronous MVP)' },
      { fromStatus: 'PROCESSING', toStatus: 'SENT', reason: 'accepted by fake_email' },
    ]);
  });

  it('records one attempt per provider call, with its latency from the clock', async () => {
    const { useCase, unitOfWork } = setUp();

    const result = await useCase.execute({ ...command, channels: [Channel.EMAIL] });

    expect(unitOfWork.attempts).toEqual([
      expect.objectContaining({
        deliveryId: result.deliveries[0]?.id,
        provider: 'fake_email',
        attemptNo: 1,
        outcome: 'succeeded',
        errorCode: null,
        retryable: false,
        latencyMs: 25,
      }),
    ]);
  });

  it('sends only the requested channels', async () => {
    const { useCase, email } = setUp();

    const result = await useCase.execute({ ...command, channels: [Channel.SMS] });

    expect(result.deliveries.map(({ channel }) => channel)).toEqual(['sms']);
    expect(email.sent).toEqual([]);
  });

  it('refuses an unknown recipient and stores nothing', async () => {
    const { useCase, unitOfWork } = setUp();

    await expect(useCase.execute({ ...command, to: 'user-999' })).rejects.toThrow(
      UnknownRecipientError,
    );
    expect(unitOfWork.notifications).toEqual([]);
  });

  it.each([
    ['an event with no templates', { event: 'order-shiped' }],
    ['channels that have no template', { channels: [Channel.PUSH] }],
  ])('refuses %s and stores nothing', async (_case, change) => {
    const { useCase, unitOfWork } = setUp();

    await expect(useCase.execute({ ...command, ...change })).rejects.toThrow(
      NoTemplatesForEventError,
    );
    expect(unitOfWork.notifications).toEqual([]);
  });

  it('fails a channel the person has no address for, without asking a provider', async () => {
    const { useCase, unitOfWork, resolved } = setUp();

    const result = await useCase.execute({ ...command, to: 'user-43' });

    expect(result.deliveries).toEqual([
      expect.objectContaining({ channel: 'email', status: 'SENT' }),
      expect.objectContaining({
        channel: 'sms',
        status: 'FAILED',
        provider: null,
        errorCode: 'missing_contact',
      }),
    ]);
    expect(resolved).toEqual(['email']);
    expect(unitOfWork.attempts).toHaveLength(1);
    expect(unitOfWork.events.at(-1)?.reason).toBe(
      'missing_contact: The end user has no sms address',
    );
  });

  it('fails a channel whose template uses a variable the payload lacks, naming it', async () => {
    const { useCase, email } = setUp();

    const result = await useCase.execute({
      ...command,
      channels: [Channel.EMAIL],
      payload: { orderId: 'A-42' },
    });

    expect(result.deliveries[0]).toMatchObject({
      status: 'FAILED',
      errorCode: 'missing_variables',
    });
    expect(email.sent).toEqual([]);
  });

  it('fails a channel the tenant has no provider for, with no attempt row', async () => {
    const { useCase, unitOfWork } = setUp({
      sms: {
        ok: false,
        retryable: false,
        errorCode: 'no_provider_configured',
        detail: 'No enabled sms provider is configured',
      },
    });

    const result = await useCase.execute({ ...command, channels: [Channel.SMS] });

    expect(result.deliveries[0]).toMatchObject({
      status: 'FAILED',
      provider: null,
      errorCode: 'no_provider_configured',
    });
    expect(unitOfWork.attempts).toEqual([]);
  });

  it('ends a RETRYABLE provider failure as FAILED in M4, keeping retryable on the attempt', async () => {
    const { useCase, unitOfWork } = setUp({
      emailResult: { ok: false, retryable: true, errorCode: 'timeout', detail: 'no answer' },
    });

    const result = await useCase.execute({ ...command, channels: [Channel.EMAIL] });

    expect(result.deliveries[0]).toMatchObject({
      status: 'FAILED',
      provider: 'fake_email',
      errorCode: 'timeout',
    });
    expect(unitOfWork.attempts[0]).toMatchObject({
      outcome: 'failed',
      errorCode: 'timeout',
      retryable: true,
    });
    expect(unitOfWork.events.at(-1)?.reason).toBe(
      'timeout: no answer (retryable; no retries until M6)',
    );
  });

  it('uses one transaction to store and one per delivery to finish', async () => {
    const { useCase, unitOfWork } = setUp();

    await useCase.execute(command);

    expect(unitOfWork.transactions).toBe(3);
  });
});

describe('SendNotification with an Idempotency-Key', () => {
  it('stores the key and the fingerprint with the notification', async () => {
    const { useCase } = setUp();

    const result = await useCase.execute(keyed());

    expect(result.notification.idempotency).toEqual({
      key: 'order-42-shipped',
      requestFingerprint: 'fp-1',
    });
    expect(result.replayed).toBe(false);
  });

  it('answers a repeat with the first notification, and stores and sends nothing new', async () => {
    const { useCase, unitOfWork, email, sms } = setUp();
    // ravi has no phone, so the first answer includes a FAILED channel with its error code.
    const first = await useCase.execute({ ...keyed(), to: 'user-43' });
    const rowsBefore = { events: unitOfWork.events.length, attempts: unitOfWork.attempts.length };

    const repeat = await useCase.execute({ ...keyed(), to: 'user-43' });

    expect(repeat).toEqual({ ...first, replayed: true });
    expect(unitOfWork.notifications).toHaveLength(1);
    expect(unitOfWork.deliveries.size).toBe(2);
    expect({ events: unitOfWork.events.length, attempts: unitOfWork.attempts.length }).toEqual(
      rowsBefore,
    );
    expect(email.sent.length + sms.sent.length).toBe(1);
  });

  it('answers a repeat even if the recipient check would now fail', async () => {
    const { useCase, unitOfWork } = setUp();
    const first = await useCase.execute(keyed());
    unitOfWork.endUsers.length = 0;

    const repeat = await useCase.execute(keyed());

    expect(repeat.notification.id).toBe(first.notification.id);
  });

  it('refuses the same key with a different body, and stores nothing', async () => {
    const { useCase, unitOfWork } = setUp();
    await useCase.execute(keyed('fp-1'));

    await expect(useCase.execute(keyed('fp-2'))).rejects.toThrow(IdempotencyKeyReusedError);
    expect(unitOfWork.notifications).toHaveLength(1);
  });

  it('answers with the winner when the insert loses a race for the key', async () => {
    const { useCase, unitOfWork, email } = setUp();
    const winner = await useCase.execute({ ...keyed(), channels: [Channel.EMAIL] });
    unitOfWork.missNextKeyLookup = true;

    const loser = await useCase.execute({ ...keyed(), channels: [Channel.EMAIL] });

    expect(loser).toEqual({ ...winner, replayed: true });
    expect(unitOfWork.notifications).toHaveLength(1);
    expect(email.sent).toHaveLength(1);
  });

  it('refuses a lost race whose winner had a different body', async () => {
    const { useCase, unitOfWork } = setUp();
    await useCase.execute(keyed('fp-1'));
    unitOfWork.missNextKeyLookup = true;

    await expect(useCase.execute(keyed('fp-2'))).rejects.toThrow(IdempotencyKeyReusedError);
  });

  it('sends twice when no key is given: only a key makes requests the same one', async () => {
    const { useCase, unitOfWork } = setUp();

    await useCase.execute(command);
    await useCase.execute(command);

    expect(unitOfWork.notifications).toHaveLength(2);
  });
});
