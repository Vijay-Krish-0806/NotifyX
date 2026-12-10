/**
 * The dashboard's template contract: what POST /console/templates and
 * POST /console/templates/{id}/versions accept.
 *
 * A template is "what to send" for one event on one channel (Acme's 'order-shipped' email). Its
 * text lives in versions that never change; saving an edit appends version N+1.
 *
 * Checked here: FORMAT (lengths, the shape of a key). Not checked here: which channels take a
 * subject. That is a business rule, so it lives once, in core (newTemplate / reviseTemplate);
 * a second copy here could drift from it. The API answers a broken rule with 400 and the code
 * template.subject_required or template.subject_not_allowed.
 */
import { z } from 'zod';
import { templatePayloadSchema } from './payload.js';

const SLUG_MAX_LENGTH = 100;
// RFC 5322 allows 998 characters per header line, but no inbox shows more than a few dozen.
// 255 leaves room for long subjects with variables while catching a body pasted by mistake.
const SUBJECT_MAX_LENGTH = 255;
// Generous for a hand-written HTML email, small enough that one request cannot fill the
// database. Postgres TEXT would take up to 1 GB.
const BODY_MAX_LENGTH = 100_000;

/**
 * A lowercase slug: letters a–z and digits, in groups joined by ONE '.', '_' or '-'
 * ("order-shipped", "billing.invoice_paid").
 *
 * Why lowercase only: the key is the event name a customer's backend sends (step 4:
 * { "event": "order-shipped" }). If case counted, "Order-Shipped" and "order-shipped" could be
 * two templates, and a send with the wrong case would silently match nothing. Refusing capitals
 * makes that mistake loud at the moment the template is created.
 * No separator at the start or end, and no two in a row: "-shipped" or "order--shipped" are
 * almost always typos.
 */
export const TEMPLATE_SLUG_PATTERN = /^[a-z0-9]+(?:[._-][a-z0-9]+)*$/;

const slug = z.string().max(SLUG_MAX_LENGTH).regex(TEMPLATE_SLUG_PATTERN, {
  error: 'Use lowercase letters and digits, joined by single . _ or - (e.g. "order-shipped")',
});

/** The event name a template answers to. Exported for the send API (step 4). */
export const templateKeySchema = slug;

/**
 * The channels, as the strings the API and database use. Kept in step with core's Channel by
 * the compiler: the service passes this value where core expects a Channel, so a channel added
 * here but not in core fails the build. (contracts may import only zod, so it cannot import
 * core's list.)
 */
export const channelSchema = z.enum(['email', 'sms', 'push', 'in_app']);

/**
 * The text of a version. The subject is trimmed (a stray space before a subject line is never
 * meant) but the body is not: whitespace in an email body or SMS can be deliberate.
 * A body of only spaces is still refused: it would send an empty-looking message.
 */
const content = {
  subject: z.string().trim().min(1).max(SUBJECT_MAX_LENGTH).nullable().default(null),
  body: z
    .string()
    .max(BODY_MAX_LENGTH)
    .refine((value) => value.trim().length > 0, { error: 'Must not be empty' }),
};

/**
 * POST /console/templates: a new template and its version 1.
 *
 * strictObject: an unknown field is an error. A typo such as "subjct" would otherwise be dropped
 * and the template saved without the subject the author typed.
 */
export const createTemplateBodySchema = z.strictObject({
  key: templateKeySchema,
  channel: channelSchema,
  // Groups templates for notification preferences (M8), e.g. "marketing". Fixed at creation for
  // now: nothing uses it yet, so changing it can wait until preferences do.
  category: slug.nullable().default(null),
  ...content,
});

export type CreateTemplateBody = z.output<typeof createTemplateBodySchema>;

/**
 * POST /console/templates/{id}/versions: save an edit as the next version.
 *
 * baseVersion is the version the editor loaded. If another save happened since, the API answers
 * 409 template.version_conflict instead of publishing text written against an old version
 * (optimistic concurrency: no lock while the person types, a check at save time).
 * The key, channel and category cannot be changed here, so they are not accepted.
 */
export const createTemplateVersionBodySchema = z.strictObject({
  baseVersion: z.int().min(1),
  ...content,
});

export type CreateTemplateVersionBody = z.output<typeof createTemplateVersionBodySchema>;

/**
 * POST /console/templates/preview: render UNSAVED text with sample data, so the editor shows
 * the result while the author types, before anything is saved as a version.
 *
 * `payload` is the same JSON object a send carries: { "name": "Asha", ... }. Size is bounded by
 * the API's 100 kB body limit, depth by templatePayloadSchema.
 */
export const previewTemplateBodySchema = z.strictObject({
  channel: channelSchema,
  ...content,
  payload: templatePayloadSchema,
});

export type PreviewTemplateBody = z.output<typeof previewTemplateBodySchema>;
