/**
 * Which HTTP status each domain error becomes. Core raises errors by MEANING ("this email is
 * taken"); deciding that this means 409 Conflict is an HTTP concern, so the table lives here, at
 * the edge, and core stays free of HTTP (hard rule 2). The worker will have its own table for
 * the same codes later (retry or give up, M6).
 *
 * Only errors a caller can cause belong here. A domain error missing from this table becomes a
 * 500: if, say, 'delivery.invalid_transition' reaches an HTTP response, that is our bug, not
 * the caller's, and a 4xx would wrongly tell them to change their request.
 */
export const DOMAIN_ERROR_STATUSES: Readonly<Record<string, number>> = {
  // Sign-up with an email that already has an account. Trade-off, on purpose: this tells the
  // caller the email is registered, which an attacker can use to list accounts. The alternative
  // (always "check your inbox", then email the owner) needs email verification, which we do not
  // have. Rate limiting (M7) makes listing slow; revisit if sign-up gets email verification.
  'account.email_already_registered': 409,
  // DELETE of an end user whom notifications point at. Their history (who was sent what) is
  // kept; the customer can still update the person. Erasing it is a later, deliberate feature.
  'end_user.has_notifications': 409,
  // A second template for the same event and channel: the send API (step 4) could not tell
  // which one to use.
  'template.already_exists': 409,
  // Someone saved a newer version since this editor loaded the template. 409, not 400: the
  // request was fine when written; the server's state moved on. Reload, then save again.
  'template.version_conflict': 409,
  // DELETE of a template that deliveries were rendered with; their history must stay true.
  'template.in_use': 409,
  // 400: the request itself breaks a rule (an email needs a subject, an SMS has none).
  'template.subject_required': 400,
  'template.subject_not_allowed': 400,
  // The subject or body is not a valid template (e.g. an unclosed {{#section}}), or uses a tag
  // we refuse ({{{raw}}}, partials). The detail says which field and why.
  'template.invalid_syntax': 400,
  // Preview text that renders to more than the limit. At send time (step 4) the same error will
  // fail the delivery for good: retrying renders the same text again.
  'template.output_too_large': 400,
  // POST /v1/notifications whose `to` names no end user of this organization (another tenant's
  // included: they are indistinguishable). 400, not 404: the URL exists; a field of the body is
  // what the caller must fix (create the person with PUT /v1/end-users/{externalId} first).
  'notification.unknown_recipient': 400,
  // The event has no template on the requested channels: nothing to send, nothing stored.
  'notification.no_templates': 400,
  // The Idempotency-Key was used before with a DIFFERENT body. 422, reserved for exactly this
  // (plan 7.2; validation errors are 400), so a client can tell "fix your body" from "you
  // reused a key" by status alone. Retrying cannot help; the client needs a new key.
  'idempotency.key_reused': 422,
};
