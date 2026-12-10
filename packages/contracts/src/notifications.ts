/**
 * The public send contract: what `POST /v1/notifications` accepts.
 *
 *   { "to": "user-42", "event": "order-shipped", "payload": { "name": "Asha", "orderId": "42" } }
 *
 * `to` is the customer's own ID for the person (an end user created earlier with PUT), `event`
 * selects the templates (their key), and `payload` fills the template's {{variables}}.
 *
 * Checked here: FORMAT. Not checked here: whether the person or the event's templates exist.
 * That needs the database, so core answers it (notification.unknown_recipient,
 * notification.no_templates).
 */
import { z } from 'zod';
import { endUserExternalIdSchema } from './end-users.js';
import { templatePayloadSchema } from './payload.js';
import { channelSchema, templateKeySchema } from './templates.js';

/**
 * POST /v1/notifications.
 *
 * strictObject: an unknown field is an error. A typo ("paylod") would otherwise be dropped and
 * the message sent without its variables; and a field such as "organizationId" is refused
 * outright rather than silently ignored (the tenant always comes from the API key, hard rule 4).
 */
export const sendNotificationBodySchema = z.strictObject({
  to: endUserExternalIdSchema,
  event: templateKeySchema,
  // Optional: a template with no variables ("Your password was changed") needs none.
  payload: templatePayloadSchema,
  // Narrows the send to these channels; left out, every channel the event has a template for.
  // At least one, and each once: "channels": [] would send nothing, and a duplicate is a bug in
  // the caller we would rather show than hide.
  channels: z
    .array(channelSchema)
    .min(1)
    .refine((channels) => new Set(channels).size === channels.length, {
      error: 'Must not list a channel twice',
    })
    .optional(),
});

export type SendNotificationBody = z.output<typeof sendNotificationBodySchema>;
