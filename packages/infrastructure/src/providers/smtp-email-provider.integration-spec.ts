/**
 * SmtpEmailProvider against a real SMTP server: a throwaway Mailpit in Docker (Testcontainers),
 * the same image as infra/docker/docker-compose.yml. The tests then read Mailpit's HTTP API to
 * check what actually arrived, not only what the provider claims.
 *
 * Mailpit accepts everything by default. MP_SMTP_ALLOWED_RECIPIENTS makes it refuse every
 * address outside example.com with "550 mailbox unavailable", which is how we get a real
 * permanent rejection on the wire.
 */
import { randomUUID } from 'node:crypto';
import { Channel, type DeliveryId, type OutboundMessage, toDeliveryId } from '@notifyx/core';
import { GenericContainer, type StartedTestContainer } from 'testcontainers';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SmtpEmailProvider, type SmtpSettings } from './smtp-email-provider.js';

const MAILPIT_IMAGE = 'axllent/mailpit:v1.34.0';
const SMTP_PORT = 1025;
const HTTP_PORT = 8025;

/** The fields of Mailpit's GET /api/v1/message/{ID} that the tests read (v1.34.0). */
interface MailpitMessage {
  MessageID: string;
  From: { Address: string };
  To: { Address: string }[];
  Bcc: { Address: string }[];
  Subject: string;
  HTML: string;
}

let mailpit: StartedTestContainer;
let settings: SmtpSettings;
let apiUrl: string;

beforeAll(async () => {
  mailpit = await new GenericContainer(MAILPIT_IMAGE)
    .withEnvironment({ MP_SMTP_ALLOWED_RECIPIENTS: '@example\\.com$' })
    .withExposedPorts(SMTP_PORT, HTTP_PORT)
    .start();
  settings = {
    host: mailpit.getHost(),
    port: mailpit.getMappedPort(SMTP_PORT),
    secure: false,
    from: 'app@notifyx.test',
  };
  apiUrl = `http://${mailpit.getHost()}:${String(mailpit.getMappedPort(HTTP_PORT))}/api/v1`;
});

afterAll(async () => {
  await mailpit.stop();
});

function email(overrides: Partial<OutboundMessage> = {}): OutboundMessage {
  return {
    deliveryId: toDeliveryId(randomUUID()),
    channel: Channel.EMAIL,
    to: 'ann@example.com',
    subject: 'Your order shipped',
    body: '<p>Order <b>A-42</b> is on its way.</p>',
    ...overrides,
  };
}

/** The message Mailpit stored for this delivery, found by the Message-ID the provider set. */
async function receivedFor(deliveryId: DeliveryId): Promise<MailpitMessage | undefined> {
  const list = (await (await fetch(`${apiUrl}/messages`)).json()) as {
    messages: { ID: string; MessageID: string }[];
  };
  // Mailpit lists the Message-ID without its angle brackets.
  const summary = list.messages.find((m) => m.MessageID === `${deliveryId}@notifyx.test`);
  if (summary === undefined) return undefined;
  return (await (await fetch(`${apiUrl}/message/${summary.ID}`)).json()) as MailpitMessage;
}

describe('SmtpEmailProvider (Mailpit)', () => {
  it('delivers the message, with a Message-ID made from the delivery id', async () => {
    const message = email();

    const result = await new SmtpEmailProvider(settings).send(message);

    expect(result).toEqual({
      ok: true,
      providerMessageId: `<${message.deliveryId}@notifyx.test>`,
    });
    const received = await receivedFor(message.deliveryId);
    expect(received).toMatchObject({
      From: { Address: 'app@notifyx.test' },
      To: [{ Address: 'ann@example.com' }],
      Subject: 'Your order shipped',
    });
    // A MIME body part ends with a line break, which Mailpit keeps.
    expect(received?.HTML.trimEnd()).toBe('<p>Order <b>A-42</b> is on its way.</p>');
  });

  it('cannot be made to add a header through the subject', async () => {
    const message = email({ subject: 'Hi\r\nBcc: thief@example.com' });

    const result = await new SmtpEmailProvider(settings).send(message);

    expect(result.ok).toBe(true);
    const received = await receivedFor(message.deliveryId);
    expect(received?.Bcc).toEqual([]);
    expect(received?.To).toEqual([expect.objectContaining({ Address: 'ann@example.com' })]);
    expect(received?.Subject).toBe('Hi Bcc: thief@example.com');
  });

  it('reports a refused mailbox as permanent, with the SMTP reply code', async () => {
    const message = email({ to: 'nobody@elsewhere.org' });

    const result = await new SmtpEmailProvider(settings).send(message);

    expect(result).toMatchObject({ ok: false, retryable: false, errorCode: 'smtp_550' });
    expect(await receivedFor(message.deliveryId)).toBeUndefined();
  });

  it('reports a server that is not listening as retryable', async () => {
    // Port 1 on this machine: nothing listens there, so the connection is refused at once.
    const provider = new SmtpEmailProvider({ ...settings, host: '127.0.0.1', port: 1 });

    const result = await provider.send(email());

    expect(result).toMatchObject({ ok: false, retryable: true, errorCode: 'connection_failed' });
  });
});
