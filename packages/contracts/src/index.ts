/**
 * @notifyx/contracts: the request and response shapes shared by the API, the dashboard and
 * (from M5) Kafka events, as zod schemas. A schema is both a runtime check and, through
 * z.output, the TypeScript type of what passed it.
 *
 * Imports only zod (enforced by lint), so the package runs in Node and in the browser alike.
 */
export {
  END_USER_EXTERNAL_ID_PATTERN,
  endUserExternalIdSchema,
  type PutEndUserBody,
  putEndUserBodySchema,
} from './end-users.js';
export { type SendNotificationBody, sendNotificationBodySchema } from './notifications.js';
export { PAYLOAD_MAX_DEPTH, templatePayloadSchema } from './payload.js';
export {
  channelSchema,
  type CreateTemplateBody,
  createTemplateBodySchema,
  type CreateTemplateVersionBody,
  createTemplateVersionBodySchema,
  type PreviewTemplateBody,
  previewTemplateBodySchema,
  TEMPLATE_SLUG_PATTERN,
  templateKeySchema,
} from './templates.js';
