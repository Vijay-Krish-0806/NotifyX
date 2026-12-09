/**
 * Rendering a template version into the message a person receives:
 *   subject "Order {{orderId}} shipped" + payload { "orderId": "A-42" }  →  "Order A-42 shipped"
 *
 * The rules live here, the template language in the adapter (ports/template-renderer.ts):
 * - Which text is HTML: only an email body. Everything else is plain text (see TemplateFormat).
 * - How long a result may be (below).
 * - What is reported as missing. This function only REPORTS missing variables; it does not
 *   refuse. The preview shows them to the author; sending (M4 step 4) will refuse a delivery
 *   that has any (agreed 2026-12-09: a customer must never get "Your order  shipped").
 *
 * Used by the preview now, and by sending from step 4, so both render exactly the same way.
 */
import { Channel } from '../delivery/channel.js';
import type { TemplateRenderer } from '../ports/template-renderer.js';
import type { JsonObject } from '../shared/json.js';
import { assertValidContent, type TemplateContent } from './template.js';

/**
 * Generous for any real subject or push title, and far below what the SMTP header line limit
 * (998 characters, RFC 5322) and inbox lists can show anyway.
 */
export const MAX_RENDERED_SUBJECT_LENGTH = 1_000;

/**
 * 512 KiB of text. Gmail already clips an email body past ~102 KB, so a real message never
 * comes near; the limit is there to stop a {{#section}} over a huge list from using up the
 * server's memory (see TemplateOutputTooLargeError).
 */
export const MAX_RENDERED_BODY_LENGTH = 512 * 1024;

export interface RenderedMessage {
  readonly subject: string | null;
  readonly body: string;
  /** Printed variables the payload did not have, subject first, without repeats. */
  readonly missingVariables: readonly string[];
}

/**
 * @throws the content rules of assertValidContent (subject for the channel, syntax): checked
 *   again here so that text is never rendered unchecked, whether it was saved or is a preview.
 * @throws TemplateOutputTooLargeError
 */
export function renderMessage(
  renderer: TemplateRenderer,
  channel: Channel,
  content: TemplateContent,
  variables: JsonObject,
): RenderedMessage {
  assertValidContent(channel, content, renderer);
  const subject =
    content.subject === null
      ? undefined
      : renderer.render(content.subject, variables, {
          format: 'text',
          maxLength: MAX_RENDERED_SUBJECT_LENGTH,
        });
  const body = renderer.render(content.body, variables, {
    format: channel === Channel.EMAIL ? 'html' : 'text',
    maxLength: MAX_RENDERED_BODY_LENGTH,
  });
  return {
    subject: subject?.text ?? null,
    body: body.text,
    missingVariables: [
      ...new Set([...(subject?.missingVariables ?? []), ...body.missingVariables]),
    ],
  };
}
