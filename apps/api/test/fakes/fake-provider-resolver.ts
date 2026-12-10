/**
 * A ProviderResolver for API tests: no database, no SMTP, and each channel's outcome chosen by
 * the test. It records every message it is asked to send, so a test can check what would have
 * gone out (the rendered subject and body, the address).
 *
 * The real resolver (provider_configs, decryption, the type registry) and the real adapters
 * (nodemailer against Mailpit) have their own integration tests in packages/infrastructure.
 * These tests are about the HTTP edge: what the API answers for each outcome.
 */
import type {
  Channel,
  OrganizationId,
  OutboundMessage,
  ProviderResolution,
  ProviderResolver,
  SendResult,
} from '@notifyx/core';

/** What a channel does when asked: accept, refuse with this failure, or have no provider at all. */
export type ChannelBehaviour =
  | { readonly kind: 'accept' }
  | { readonly kind: 'refuse'; readonly result: Extract<SendResult, { ok: false }> }
  | { readonly kind: 'unconfigured' };

export class FakeProviderResolver implements ProviderResolver {
  /** Every message handed to a provider, in order, with the tenant that sent it. */
  readonly sent: { organizationId: OrganizationId; message: OutboundMessage }[] = [];
  private readonly behaviours = new Map<Channel, ChannelBehaviour>();

  /** Sets what `channel` does from now on. Every channel accepts until told otherwise. */
  behave(channel: Channel, behaviour: ChannelBehaviour): void {
    this.behaviours.set(channel, behaviour);
  }

  /** Back to "every channel accepts" and nothing sent, between tests. */
  reset(): void {
    this.behaviours.clear();
    this.sent.length = 0;
  }

  resolve(organizationId: OrganizationId, channel: Channel): Promise<ProviderResolution> {
    const behaviour = this.behaviours.get(channel) ?? { kind: 'accept' };
    if (behaviour.kind === 'unconfigured') {
      return Promise.resolve({
        ok: false,
        retryable: false,
        errorCode: 'no_provider_configured',
        detail: `No enabled ${channel} provider is configured`,
      });
    }
    return Promise.resolve({
      ok: true,
      provider: {
        name: `fake_${channel}`,
        channel,
        send: (message) => {
          this.sent.push({ organizationId, message });
          return Promise.resolve<SendResult>(
            behaviour.kind === 'accept'
              ? { ok: true, providerMessageId: `fake-${message.deliveryId}` }
              : behaviour.result,
          );
        },
      },
    });
  }
}
