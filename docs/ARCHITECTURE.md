# NotifyX Architecture Reference

Living reference. Updated in the same change that adds or alters anything listed here.
Design and reasoning live in NOTIFYX_BUILD_PLAN.md; this file records what actually exists.

## Versions

Pinned exactly in `package.json` / `pnpm-lock.yaml`.

| Tool                   | Version | Note                                                                                      |
| ---------------------- | ------- | ----------------------------------------------------------------------------------------- |
| Node.js                | 26.13.1 | Active LTS; `engines` requires >= 26.1 (`crypto.randomUUIDv7`)                            |
| pnpm                   | 12.23.0 | Pinned via `packageManager`                                                               |
| TypeScript             | 6.0.3   | **Exception:** 7.0.2 is latest, but typescript-eslint 8.74.0 supports `typescript <6.1.0` |
| ESLint                 | 10.15.0 | Flat config, `defineConfig` from `eslint/config`                                          |
| @eslint/js             | 10.0.1  |                                                                                           |
| typescript-eslint      | 8.74.0  | `strictTypeChecked` + `stylisticTypeChecked`, `projectService`                            |
| eslint-config-prettier | 10.1.8  | Turns off ESLint rules that conflict with Prettier                                        |
| Prettier               | 3.10.1  |                                                                                           |
| globals                | 17.14.0 |                                                                                           |
| @types/node            | 26.6.11 | Matches Node major                                                                        |

### apps/api

| Package                                         | Version                 | Note                                                                                                                            |
| ----------------------------------------------- | ----------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| @nestjs/common, core, platform-express, testing | 12.6.3                  | Express adapter (Express 5.3.0); ESM-only packages                                                                              |
| @nestjs/cli                                     | 12.0.15                 | SWC builder, `typeCheck: true` runs `tsc --noEmit` alongside                                                                    |
| @swc/core / @swc/cli                            | 1.16.22 / 0.8.2         | `@swc/core` build script allowed via `allowBuilds` in `pnpm-workspace.yaml`                                                     |
| nestjs-pino / pino / pino-http                  | 5.3.2 / 10.4.0 / 11.0.0 |                                                                                                                                 |
| pino-pretty                                     | 13.2.0                  | Dev only, used as a pipe; the app always writes JSON                                                                            |
| zod                                             | 4.6.7                   | Env validation at boot                                                                                                          |
| vitest / unplugin-swc                           | 5.1.2 / 2.0.0           | Tests compiled with SWC, as in the NestJS SWC recipe                                                                            |
| supertest                                       | 7.3.2                   |                                                                                                                                 |
| reflect-metadata / rxjs                         | 0.2.2 / 7.8.2           | Nest peer dependencies                                                                                                          |
| @nestjs/terminus                                | 12.2.0                  | Readiness checks; custom indicators, `degradedOnFailure()` for Kafka, SIGTERM drain                                             |
| jose                                            | 6.2.19                  | Console access tokens (HS256 JWT); no dependencies. Does not check HMAC key length                                              |
| cookie                                          | 2.0.2                   | `parseCookie` reads the refresh cookie on the auth routes only; no dependencies                                                 |
| @notifyx/contracts                              | workspace               | Request schemas (`/v1/end-users`, `/v1/notifications`, `/console/templates`, incl. preview); tests alias it to `src/` like core |

### packages/core (`@notifyx/core`)

The domain: entities, the delivery state machine, use cases, ports. **No runtime dependencies**,
not even Node.js. The dependency rule has three guards. ESLint (`eslint.config.js`) allows only
relative imports in `packages/core/src` (spec files may also import `vitest`) and bans dynamic
`import()` and `import("x").Type`; it runs in CI through `pnpm lint`. `tsconfig.json` sets `rootDir: "src"` (importing a file outside it fails with
TS6059) and `tsconfig.build.json` sets `types: []` (Node globals such as `process` don't
compile). Same `exports` layout as infrastructure: TypeScript reads `src/`, Node runs `dist/`.

Ports defined so far (implemented in `packages/infrastructure`, see below): `UnitOfWork`
(`run(work)` with transaction-bound repositories, `endUsers` and `templates` among them),
`EndUserRepository` (`upsert` → `created` | `updated`, `findByExternalId`, `remove` → `deleted` | `notFound`, or `EndUserHasNotificationsError`),
`TemplateRepository` (`add`, `addVersion` guarded by the base version or `TemplateVersionConflictError`,
`findById`, `list`, `findVersion`, `listVersions`, `remove` → `deleted` | `notFound`, or `TemplateInUseError`),
`NotificationRepository` (`add` → `added` | `idempotency_key_taken` (nothing written; a key
collision never throws, so the transaction can still read the winner), `findById`,
`findByIdempotencyKey`), `DeliveryRepository` (`save` = insert, or update guarded by the
loaded version; `findById`; `findByNotification` in channel enum order), `IdGenerator` (UUIDv7), `Clock`, `TemplateRenderer` (`syntaxError(source)` →
reason or undefined; `render(source, variables, { format: 'html' | 'text', maxLength })` →
`{ text, missingVariables }`, or `TemplateOutputTooLargeError`). `TenantContext` (organization + actor, the
gateway's output and every use case's tenant input) lives in `src/tenant/`. Templates (`src/template/`):
`newTemplate` (version 1) and `reviseTemplate` (version N+1, current at once; `baseVersion` must equal
`currentVersion`) are the only way to build a template or version; subject required for email,
refused for SMS, optional for push and in-app; subject and body must pass the renderer's syntax
check (`TemplateSyntaxError`, naming the field). `renderMessage` (`src/template/render.ts`) checks
the same rules, then renders: HTML escaping for an email body only, plain text for subjects and
other channels; limits 1 000 characters (subject) and 512 KiB (body); returns
`missingVariables` (printed variables that are absent, null, a list or an object; deduplicated)
without refusing. `NotificationProvider` (`src/ports/notification-provider.ts`): `name`, `channel`, `send(OutboundMessage)` → `{ ok: true, providerMessageId }` or `{ ok: false, retryable, errorCode, detail }`; failures are returned, not thrown (a throw means a caller bug, e.g. wrong channel). `OutboundMessage` = `deliveryId` (idempotency key where a provider supports one), `channel`, `to`, `subject`, `body` (HTML for email). `ProviderResolver` (`src/ports/provider-resolver.ts`): `resolve(organizationId, channel)` → `{ ok: true, provider }` or the same failure shape as a send, with codes in `ProviderResolutionCode`: `no_provider_configured` (permanent), `provider_config_invalid` (permanent), `provider_config_unreadable` (retryable); rejects only if the lookup itself fails.

Use case `SendNotification` (`src/notification/send-notification.ts`), **synchronous MVP that M5 replaces**: `execute({ organizationId, to: externalId, event, payload, channels?, idempotency: { key, requestFingerprint } | null })` → `{ notification, deliveries, replayed }`. Idempotency (M4 step 5), inside transaction 1: first a lookup by key (found → replay, before the recipient and template checks); then the insert, where the unique `(organization_id, idempotency_key)` settles a race (`idempotency_key_taken` → read the winner → replay). A replay compares fingerprints (different → `IdempotencyKeyReusedError`, `idempotency.key_reused`, nothing stored), sends nothing and returns the stored notification with its deliveries as they are now (`replayed: true`). Transaction 1: find the end user (`UnknownRecipientError`, `notification.unknown_recipient`) and the event's current templates via `TemplateRepository.findCurrentForEvent`, narrowed by `channels` (none left → `NoTemplatesForEventError`, `notification.no_templates`); store the notification and one delivery per channel, moved `PENDING → PROCESSING`. Then per delivery, outside any transaction: address (email → `email`, SMS → `phone`, push and in-app → none in M4), render, resolve, send, timed with the Clock. Transaction per delivery: `SENT` or `FAILED` with its event, plus a `delivery_attempts` row (attempt 1) when a provider was called. Failure codes without a provider call (no attempt row): `missing_contact`, `missing_variables`, `template_output_too_large`, and the resolver's codes. A retryable send failure also ends `FAILED` in M4 (reason ends "retryable; no retries until M6"; the attempt keeps `retryable = true`). Timeline reasons are capped at 500 characters. Known gap: a crash between send and record leaves the delivery `PROCESSING` (M5 closes it). `Delivery.assignProvider(name)` sets `deliveries.provider`, only while `PROCESSING`, no event. `Delivery.transitionTo` takes `errorCode` in the status change: required for a failure status (`FAILED`, `RETRY_WAITING`, `DEAD_LETTER`), refused for any other; it sets `deliveries.error_code`, which describes the current status (leaving a failure status clears it). `DeliveryAttemptRepository.add` (insert only) is in the Unit of Work as `deliveryAttempts`.

| Package | Version | Note                                                              |
| ------- | ------- | ----------------------------------------------------------------- |
| vitest  | 5.1.2   | Dev only; plain TypeScript tests, no SWC (core has no decorators) |

### packages/contracts (`@notifyx/contracts`)

Request (and later response and Kafka event) schemas as zod, shared by the API, the dashboard
(step 7) and the OpenAPI generator (step 6). Imports only `zod` and its own files (ESLint
allowlist, like core); `tsconfig.build.json` sets `types: []` because it also runs in the browser.
Same `exports` layout as core: TypeScript reads `src/`, Node runs `dist/`.

- `endUserExternalIdSchema`: 1–128 of `A–Z a–z 0–9 . _ ~ @ : + -` (it travels in the URL path).
- `putEndUserBodySchema`: `z.strictObject` (unknown fields rejected), every field nullable and
  defaulting to null (PUT replaces). `email` ≤ 254; `phone` E.164; `locale` BCP 47 via
  `Intl.getCanonicalLocales`, stored canonical; `timezone` `Area/Location` or `UTC` and accepted by
  `Intl.DateTimeFormat`, stored as sent (Intl renames Asia/Kolkata to Asia/Calcutta; probed on
  Node 26.13.1, ICU 78.3).
- `templatePayloadSchema` (`src/payload.ts`): a JSON object, `{}` when absent, nested at most
  `PAYLOAD_MAX_DEPTH` = 32 levels. The depth is checked iteratively before zod's recursive JSON
  check, which throws `RangeError` (a 500) at about 40 000 levels (80 KB, under the 100 KB body
  limit; measured on zod 4.6.7). Used by the preview and the send.
- `sendNotificationBodySchema`: strict `{ to, event, payload, channels? }`; `to` an externalId,
  `event` a template key, `channels` non-empty with no duplicates.

| Package | Version | Note                    |
| ------- | ------- | ----------------------- |
| zod     | 4.6.7   | The only runtime import |
| vitest  | 5.1.2   | Dev only                |

### packages/infrastructure (`@notifyx/infrastructure`)

Shared by api and worker. Compiled with `tsc` to `dist/`; its `exports` point TypeScript at
`src/` (so typecheck and lint need no build) and Node at `dist/` (so apps need a build to run).
Vitest in each app aliases it, and `@notifyx/core` which it depends on, to `src/`; `pnpm dev`
builds core first.

Credential encryption (`src/crypto/provider-config-cipher.ts`): `ProviderConfigCipher(current, previous[])`, Node built-in AES-256-GCM. `encrypt(config, binding)` → `version ‖ iv ‖ tag ‖ ciphertext` with a random 12-byte IV per call; `decrypt(blob, binding)` picks the key by the version byte and throws `ProviderConfigDecryptionError` (`malformed` | `unknown_key_version` | `authentication_failed` | `not_an_object`; never key or plaintext). The binding (organization id, channel, type) is AAD, so a blob copied to another row does not decrypt. Rotation: new key as `current` with version 2, old one in `previous`. Used by the seed and by `PrismaProviderResolver`.

Provider factory (`src/providers/`): `PrismaProviderResolver(prisma, cipher, types = PROVIDER_TYPES)` reads the tenant's enabled `provider_configs` row with the lowest `priority` for the channel (failover across rows is M6), on every send (no cache), outside any transaction. Then: unknown type or a type filed under another channel → `provider_config_invalid`; decrypt failure `unknown_key_version` / `authentication_failed` → `provider_config_unreadable` (retryable: a key fix cures it), `malformed` / `not_an_object` → `provider_config_invalid`; settings checked by the type's zod `strictObject` → `provider_config_invalid` with `detail` naming fields and zod issue codes, never values. `PROVIDER_TYPES` (a `Map`, keyed by `type`): `smtp` (email: `host`, `port` 1–65535, `secure`, `auth?: { user, pass }`, `from` email), `mock_sms` (sms: `from` E.164), `mock_push` (push: `appId`). A new provider = one registry entry, no change to the resolver or the use case.

Mock providers (`src/providers/mock-providers.ts`, delivery error codes): success → `providerMessageId` = `<name>-<deliveryId>` (same on a resend). Deterministic magic recipients: SMS `+15550100001` / push `mock-token-rejected` → `mock_rejected` (permanent); SMS `+15550100002` / push `mock-token-unavailable` → `mock_unavailable` (retryable). Recipient not E.164 (SMS) or not a 1–4096-character token without whitespace (push) → `invalid_recipient` (permanent). They log nothing (recipient and body are personal data).

Adapters for the core ports (`src/database/`, `src/templating/`, `src/providers/`, `src/`):

| Port                                         | Adapter                                                  | Notes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| -------------------------------------------- | -------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `UnitOfWork`                                 | `PrismaUnitOfWork`                                       | `prisma.$transaction(callback)`: commit on resolve, rollback and rethrow on throw. Prisma defaults: `maxWait` 2 s, `timeout` 5 s. Read Committed (Postgres default). No nesting                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `DeliveryAttemptRepository`                  | `PrismaDeliveryAttemptRepository`                        | Not exported. Insert only; a duplicate `attempt_no` fails the unique key and rolls back the transaction, status change included                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `NotificationRepository`                     | `PrismaNotificationRepository`                           | Not exported: built only by the Unit of Work on its transaction client. Lookups by `(organization_id, id)`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `DeliveryRepository`                         | `PrismaDeliveryRepository`                               | Not exported. Insert at `version` 1, or `updateMany ... SET version = v + 1 WHERE version = savedVersion` (0 rows → `DeliveryConcurrentUpdateError`; a version, not the status, so repeated statuses cannot fool it); then `createMany` of the unsaved events; then `markSaved(newVersion)`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `OrganizationRepository`, `MemberRepository` | `PrismaOrganizationRepository`, `PrismaMemberRepository` | Not exported. `findByEmail` is the one lookup not scoped by organization (login starts from the email). A unique violation on `members_email_key` → `EmailAlreadyRegisteredError`; matched by constraint name from `meta.driverAdapterError.cause.constraint.index` (shape probed on Prisma 7.10.1)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `RefreshTokenRepository`                     | `PrismaRefreshTokenRepository`                           | Not exported. `findByHash` joins the member for its organization. `revokeIfActive`: `UPDATE … WHERE id AND revoked_at IS NULL`, true only for the caller that flipped it (two racing transactions: exactly one wins, proven in an integration test). `revokeFamily` touches only active tokens, keeping earlier `revoked_at` values                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `ApiKeyRepository`                           | `PrismaApiKeyRepository`                                 | Not exported. Console methods filter by `organization_id` (the tenant boundary): `listByOrganization` newest first via `(organization_id, created_at)`; `revoke` returns `revoked`, `alreadyRevoked` (first `revoked_at` kept) or `notFound` (also for another tenant's key). Gateway methods run before a tenant is known: `findByPrefix` (unique index), `recordLastUsed` (`WHERE last_used_at IS NULL OR last_used_at < $at`, never moves backwards)                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `EndUserRepository`                          | `PrismaEndUserRepository`                                | Not exported. Identity is `(organization_id, external_id)`; every query filters by both. `upsert`: `INSERT … ON CONFLICT DO NOTHING RETURNING` (`createManyAndReturn` + `skipDuplicates`), else `UPDATE … RETURNING` of the contact fields, looped twice for a delete between the two; returns `created` or `updated` (10 concurrent upserts → 1 row, 1 created, proven with a barrier; naive check-then-insert fails that test). `remove`: `deleteMany`; FK `notifications_organization_id_end_user_id_fkey` (ON DELETE RESTRICT, Postgres `23001`, Prisma `P2003`) → `EndUserHasNotificationsError`                                                                                                                                                                                                                                                                               |
| `TemplateRepository`                         | `PrismaTemplateRepository`                               | Not exported. Every query filters by `organization_id`. `findCurrentForEvent`: templates by `(organization_id, key)` ordered by channel, then exactly their current versions (second query, also tenant-filtered); a template deleted in between is skipped. `add`: unique `templates_organization_id_key_channel_key` → `TemplateAlreadyExistsError`. `addVersion`: `UPDATE templates SET current_version = N+1 WHERE … AND current_version = N` first (takes the row lock), 0 rows → `TemplateVersionConflictError`, then inserts the version (10 concurrent saves from one base → 1 wins, 9 conflicts, proven with a barrier; without the condition the test fails). `remove`: one `deleteMany` on templates, versions cascade; a used version hits `deliveries_organization_id_template_version_id_fkey` (RESTRICT) → `TemplateInUseError`, nothing deleted                     |
| `PasswordHasher`                             | `Argon2idPasswordHasher`                                 | Node built-in `crypto.argon2` (>= 24.7). OWASP minimum cost m=19456 KiB, t=2, p=1 (~29 ms median per hash, i5-12450H, measured 2026-12-03); 16-byte salt, 32-byte hash; PHC string `$argon2id$v=19$m=…,t=…,p=…$salt$hash`; verify reads the cost from the stored string; input NFKC-normalized; constant-time compare                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `IdGenerator`                                | `UuidV7IdGenerator`                                      | `crypto.randomUUIDv7()` (Node built-in). Random order within one millisecond                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `TemplateRenderer`                           | `MustacheTemplateRenderer` (`src/templating/`)           | mustache.js with an own-properties-only lookup that never calls functions (stock lookup uses `in` and calls inherited `constructor`, `toString`, `items.map`), a fresh `Writer` per call (stock default writer caches every template forever), output counted per leaf and stopped at `maxLength`. `syntaxError` also refuses `{{{x}}}` / `{{& x}}` (unescaped) and partials                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `Clock`                                      | `SystemClock`                                            | `new Date()`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `NotificationProvider` (email)               | `SmtpEmailProvider` (`src/providers/`)                   | nodemailer, one connection per message, settings (`host`, `port`, `secure`, `auth?`, `from`) via constructor (step 3b: decrypted tenant config). Timeouts 2 s connect / 5 s greeting / 15 s socket / 2 s DNS (library defaults: minutes). `requireTLS` when `auth` is set on a non-`secure` connection. `to` and `from` must be one plain address (nodemailer sends `"a@x, b@y"` to both): else `invalid_recipient`, permanent. Message-ID `<deliveryId@from-domain>`. File and URL access disabled. `classifySmtpError`: reply code wins (`smtp_<code>`, permanent only if nodemailer sets `permanent: true`, i.e. 5xx except 503); `EAUTH`/`ENOAUTH` → `auth_failed`, `ETLS`/`EREQUIRETLS` → `tls_failed`, `ECONFIG` → `provider_misconfigured` (permanent); `ETIMEDOUT` → `timeout`, `ECONNECTION`/`ESOCKET`/`EDNS` → `connection_failed`, anything else → `unknown` (retryable) |
| `NotificationProvider` (sms, push)           | `MockSmsProvider`, `MockPushProvider` (`src/providers/`) | Talk to nothing; see "Mock providers" above                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |

Nest wiring: `InfrastructureModule.forRoot` also provides the ports under the tokens in
`src/port-tokens.ts` (`UNIT_OF_WORK` when `postgres` is configured, `PROVIDER_RESOLVER` (a
`PrismaProviderResolver` with a key-version-1 cipher) when `providerConfigs: { key }` is too, plus
`PASSWORD_HASHER`, `ID_GENERATOR`, `CLOCK`, `TEMPLATE_RENDERER`). `providerConfigs` without
`postgres` throws at boot. Only a process that sends gets the key: the API in M4. One `PrismaDatabase` (Prisma Client) per process, lazy, disconnected at
shutdown; it is a second small pool next to `PostgresClient`'s (readiness).

| Package                                                 | Version          | Note                                                                                                                                                                                                                                       |
| ------------------------------------------------------- | ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| pg / @types/pg                                          | 8.23.1 / 8.23.1  | Postgres pool; same driver Prisma 7's `@prisma/adapter-pg` uses                                                                                                                                                                            |
| prisma (CLI, dev) / @prisma/client / @prisma/adapter-pg | 7.10.1           | **Exception:** npm `latest` for the `prisma` CLI is 8.0.0-rc.36 (release candidate); 7.10.1 is the latest stable. `engines` accepts Node >=24. Only `@prisma/engines` may run its install script (downloads the schema engine for migrate) |
| tsx                                                     | 4.23.15          | Dev only; runs `src/database/seed.ts` for `prisma db seed`. Its `esbuild` install script is denied (pnpm already installs the platform binary)                                                                                             |
| testcontainers / @testcontainers/postgresql             | 12.2.2           | Dev only; integration tests start `postgres:18.7` (same as compose). Install scripts of its Docker-client deps (`ssh2`, `cpu-features`, `protobufjs`) are denied: optional SSH speed-ups and a warning only                                |
| vitest                                                  | 5.1.2            | Dev only; `pnpm test` runs `*.spec.ts` (no Docker); `vitest.integration.config.ts` runs `*.integration-spec.ts` (global setup in `test/`)                                                                                                  |
| redis (node-redis)                                      | 6.4.0            | `disableOfflineQueue: true`; connect not awaited at boot (it retries until reachable)                                                                                                                                                      |
| @platformatic/kafka                                     | 2.20.0           | Admin client for metadata checks; supports Kafka 3.5.0–4.2.0                                                                                                                                                                               |
| zod                                                     | 4.6.7            | Shared setting rules: `databaseUrlSetting`, `redisUrlSetting`, `kafkaBrokersSetting`                                                                                                                                                       |
| mustache / @types/mustache                              | 4.2.0 / 4.2.6    | Logic-less templates; no dependencies. Last release 2021 (finished spec); ESM build exports only `default`                                                                                                                                 |
| nodemailer                                              | 10.6.4           | SMTP client; ships its own types; errors carry `responseCode` and `permanent`. Integration tests start `axllent/mailpit:v1.34.0` (same as compose) with `MP_SMTP_ALLOWED_RECIPIENTS` for a real 550                                        |
| @nestjs/common / nestjs-pino                            | ^12.0.0 / ^5.3.0 | Peer dependencies (the apps provide them)                                                                                                                                                                                                  |

### apps/worker

| Package                                | Version                        | Note                                                          |
| -------------------------------------- | ------------------------------ | ------------------------------------------------------------- |
| @nestjs/common, core, testing          | 12.6.3                         | `createApplicationContext()`: no HTTP adapter                 |
| @nestjs/cli, @swc/core, @swc/cli       | 12.0.15 / 1.16.22 / 0.8.2      | Same SWC build as api                                         |
| nestjs-pino / pino / pino-http         | 5.3.2 / 10.4.0 / 11.0.0        | Same logger as api; no request middleware in a standalone app |
| zod, vitest, unplugin-swc, pino-pretty | 4.6.7 / 5.1.2 / 2.0.0 / 13.2.0 | As in api                                                     |

### apps/dashboard

Next.js App Router, run on `127.0.0.1:3001`. Own tsconfig with `moduleResolution: "bundler"`
(Turbopack resolves imports, not Node). Linted by the root config plus Next's `core-web-vitals`
and React hooks rules; `components/ui/` (generated by the shadcn CLI) skips explicit return types.

| Package                                                  | Version                 | Note                                                                                                  |
| -------------------------------------------------------- | ----------------------- | ----------------------------------------------------------------------------------------------------- |
| next                                                     | 16.4.6                  | App Router, Turbopack (default in 16); `next lint` no longer exists, ESLint CLI is used               |
| react / react-dom                                        | 19.3.1                  |                                                                                                       |
| @types/react / @types/react-dom                          | 19.3.3 / 19.3.0         |                                                                                                       |
| tailwindcss / @tailwindcss/postcss                       | 4.3.5                   | Tailwind 4 via PostCSS                                                                                |
| @tanstack/react-query                                    | 5.108.4                 | `environmentManager.isServer()` (the `isServer` boolean is deprecated)                                |
| shadcn (CLI + `shadcn/tailwind.css`)                     | 4.23.1                  | Style `base-nova`, Base UI primitives; components copied into `components/ui/`                        |
| @base-ui/react                                           | 1.9.0                   | Primitives under the shadcn components                                                                |
| cn                                                       | 0.5.2                   | Class-name merge used by shadcn (`lib/utils.ts`); published by shadcn, replaces clsx + tailwind-merge |
| class-variance-authority / tw-animate-css / lucide-react | 0.7.1 / 1.4.0 / 1.84.0  | shadcn dependencies; icons                                                                            |
| zod                                                      | 4.6.7                   | Validates `NEXT_PUBLIC_API_URL` and API responses                                                     |
| vitest / @vitejs/plugin-react / jsdom                    | 5.1.2 / 6.3.0 / 31.0.1  | Component tests in a simulated DOM                                                                    |
| @testing-library/react / dom / jest-dom                  | 16.3.3 / 10.4.2 / 8.0.0 |                                                                                                       |

Root dev dependencies for the dashboard's lint rules: `@next/eslint-plugin-next` 16.4.6,
`eslint-plugin-react-hooks` 7.1.1.

### Docker images (`infra/docker/docker-compose.yml`)

| Image           | Tag     | Note                                                                                                                 |
| --------------- | ------- | -------------------------------------------------------------------------------------------------------------------- |
| postgres        | 18.7    | **Exception:** 19.0 is latest; Prisma 7 supports PostgreSQL 9.6–18 (v7 supported-databases page, checked 2026-11-29) |
| redis           | 8.12.0  |                                                                                                                      |
| apache/kafka    | 4.2.2   | **Exception:** 4.4.0 is latest; @platformatic/kafka 2.20.0 supports Kafka 3.5.0–4.2.0                                |
| kafbat/kafka-ui | v1.5.1  | Maintained fork; provectuslabs/kafka-ui unmaintained since 2024-04                                                   |
| axllent/mailpit | v1.34.0 |                                                                                                                      |

## Local services

All bound to `127.0.0.1` only. Use `127.0.0.1`, not `localhost`, from the Windows host.

| Service      | Host address              | Inside compose network | Notes                                                                       |
| ------------ | ------------------------- | ---------------------- | --------------------------------------------------------------------------- |
| Postgres     | 127.0.0.1:5433            | postgres:5432          | 5433 avoids a local Postgres on 5432                                        |
| Redis        | 127.0.0.1:6379            | redis:6379             | No auth (local only)                                                        |
| Kafka        | 127.0.0.1:9094 (EXTERNAL) | kafka:9092 (INTERNAL)  | KRaft single node; controller on 9093 (not exposed); auto-create topics off |
| Kafka UI     | http://127.0.0.1:8080     | kafka-ui:8080          |                                                                             |
| Mailpit SMTP | 127.0.0.1:1025            | mailpit:1025           |                                                                             |
| Mailpit UI   | http://127.0.0.1:8025     | mailpit:8025           | In-memory store                                                             |
| API (app)    | http://127.0.0.1:3000     | (runs on the host)     | `API_PORT`; CORS allows only `DASHBOARD_ORIGIN`                             |
| Dashboard    | http://127.0.0.1:3001     | (runs on the host)     | Next.js; calls the API from the browser                                     |

Named volumes: `postgres-data`, `redis-data`, `kafka-data` (prefixed `notifyx_` by compose).

## Environment variables

Local values for all of them live in `.env.example` (copy to `.env`, which is git-ignored). `pnpm dev` and `pnpm infra:*` load `.env`; each app validates only what it uses. Production never reads a file: the platform injects real variables.

| Name                       | Used by                                 | Default         | Notes                                                                                                                                                                                                                                                            |
| -------------------------- | --------------------------------------- | --------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POSTGRES_USER`            | compose (postgres)                      | `notifyx`       | Dev-only default                                                                                                                                                                                                                                                 |
| `POSTGRES_PASSWORD`        | compose (postgres)                      | `notifyx_dev`   | Dev-only default; port bound to 127.0.0.1                                                                                                                                                                                                                        |
| `POSTGRES_DB`              | compose (postgres)                      | `notifyx`       |                                                                                                                                                                                                                                                                  |
| `NODE_ENV`                 | api, worker                             | none (required) | `development`, `test` or `production`; API refuses to start without it                                                                                                                                                                                           |
| `API_PORT`                 | api                                     | `3000`          | Integer 1–65535                                                                                                                                                                                                                                                  |
| `LOG_LEVEL`                | api, worker                             | `info`          | `fatal` `error` `warn` `info` `debug` `trace` `silent`                                                                                                                                                                                                           |
| `DATABASE_URL`             | api, worker, prisma CLI                 | none (required) | `postgres://` or `postgresql://` URL; contains the password, never logged. Local: `postgresql://notifyx:notifyx_dev@127.0.0.1:5433/notifyx`                                                                                                                      |
| `REDIS_URL`                | api                                     | none (required) | `redis://` or `rediss://`. Local: `redis://127.0.0.1:6379`                                                                                                                                                                                                       |
| `KAFKA_BROKERS`            | api, worker                             | none (required) | Comma-separated `host:port` bootstrap list. Local (host): `127.0.0.1:9094`                                                                                                                                                                                       |
| `SHUTDOWN_DRAIN_MS`        | api                                     | `5000`          | 0–60000. After SIGTERM, readiness reports 503 `shutting_down` for this long before the server closes                                                                                                                                                             |
| `DASHBOARD_ORIGIN`         | api                                     | none (required) | The one browser origin CORS allows, e.g. `http://127.0.0.1:3001`. Exact origin: no path, no trailing slash                                                                                                                                                       |
| `JWT_SECRET`               | api                                     | none (required) | Signs and verifies console access tokens (HS256). At least 32 bytes (RFC 7518 3.2). Secret: never logged; `.env.example` holds a public dev-only value                                                                                                           |
| `ACCESS_TOKEN_TTL_SECONDS` | api                                     | `900`           | 60–3600. Access token lifetime; access tokens cannot be revoked early, so keep it short                                                                                                                                                                          |
| `REFRESH_TOKEN_TTL_DAYS`   | api                                     | `30`            | 1–90. Refresh token lifetime; each rotation restarts it (sliding), so it is days of inactivity before signing in again                                                                                                                                           |
| `PROVIDER_CONFIG_KEY`      | api, seed (worker when it sends, M5/M6) | none (required) | AES-256-GCM key for `provider_configs.config_encrypted`: standard base64 of exactly 32 random bytes (`providerConfigKeySetting`). Key version 1. Secret: never logged; `.env.example` holds a public dev-only value. Changing it makes stored configs unreadable |
| `NEXT_PUBLIC_API_URL`      | dashboard (build time)                  | none (required) | API base URL, e.g. `http://127.0.0.1:3000`. Inlined into the browser bundle at `next build`: public, never a secret; changing it needs a rebuild                                                                                                                 |
| `WORKER_CHECK_INTERVAL_MS` | worker                                  | `30000`         | 1000–600000. How often the worker's dependency monitor checks Postgres and Kafka; it logs only changes of state                                                                                                                                                  |

## Continuous integration

`.github/workflows/ci.yml`, on every push to `main` and every pull request, two parallel jobs. **verify**:
format:check → lint → typecheck → test → build, on `ubuntu-latest` with Node from `.node-version`
and pnpm from `packageManager`. Read-only token (`permissions: contents: read`); superseded runs
are cancelled. **integration**: `pnpm test:integration` (Docker is preinstalled on the runner).

**Integration tests** (`pnpm test:integration`, needs Docker): a global setup starts one Postgres
container per run and applies the migrations (`prisma migrate deploy`) to `notifyx_template`; each
test gets its own copy (`CREATE DATABASE ... TEMPLATE`), so parallel tests never share rows. The
container is removed at the end. `migrations.integration-spec.ts` fails when `schema.prisma` and
the migrations disagree (`prisma migrate diff --exit-code`). `constraints.integration-spec.ts`
breaks every unique key (per tenant or global), every CHECK and a composite tenant foreign key on
purpose, so a migration that drops one fails the build. Prisma 7.10.1 error shapes it relies on:
unique `P2002`, foreign key `P2003`, CHECK `P2039` with Postgres `23514` and the constraint name in
`meta.driverAdapterError.cause`.

**API integration tests** (`apps/api/vitest.integration.config.ts`, files `test/*.integration-spec.ts`)
reuse that global setup through `@notifyx/infrastructure/testing` (`createTestDatabase`) and boot
the real `AppModule` on a fresh database (`createPostgresTestApp`: production repositories and Unit
of Work; only Redis, Kafka and argon2id's cost replaced). **Tenant isolation suite**
(`tenant-isolation.integration-spec.ts`): two organizations signed up through the API; for every
tenant route, one attacks with the other's real IDs and must get 404 (never 403) with the data
unchanged, and naming the other organization in the query, an `X-Organization-Id` header or the body
must change nothing. Its route inventory reads Express 5's `app.router` and fails when a served route
has neither an isolation case nor a written exemption, so **every new endpoint must add its entry to
`ROUTES` there**. Middleware mounts are excluded by path (`/{*splat}`: nestjs-pino request logging).

| Action           | Version | Pinned commit                                                                                           |
| ---------------- | ------- | ------------------------------------------------------------------------------------------------------- |
| actions/checkout | v7.0.1  | `3d3c42e5aac5ba805825da76410c181273ba90b1`                                                              |
| pnpm/setup       | v3.2.0  | `731dfb6463bbd11c11fd0ee11fe00ed0e36d48a1` (installs pnpm + Node, frozen-lockfile install, store cache) |

## Tables

Defined in `packages/infrastructure/prisma/schema.prisma`; SQL in `prisma/migrations/` (append-only).
Conventions: `uuid` IDs set by the app (UUIDv7), `timestamptz(3)` times, Postgres enums with the
strings `core` uses. Tenant-owned children reference parents by `(organization_id, id)` (composite
foreign keys; each parent has `unique (organization_id, id)`), so a row can never point into another
tenant. Composite indexes lead with `organization_id`.

| Table               | Purpose                                                                                                                                                                             | Unique / index (besides PK and `(organization_id, id)`)                                               | Checks                                                                                               | Since |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- | ----- |
| `organizations`     | Tenants; `plan` enum `free`/`pro`                                                                                                                                                   |                                                                                                       |                                                                                                      | M2    |
| `members`           | Console users                                                                                                                                                                       | unique `email` (global: login has no tenant); index `organization_id`                                 |                                                                                                      | M2    |
| `refresh_tokens`    | Rotating refresh tokens; tenant via `member_id`                                                                                                                                     | unique `token_hash`; index `member_id`, `family_id`                                                   |                                                                                                      | M2    |
| `api_keys`          | Public API keys (hash only)                                                                                                                                                         | unique `key_prefix` (global: looked up before tenant is known); index `(organization_id, created_at)` |                                                                                                      | M2    |
| `end_users`         | Recipients                                                                                                                                                                          | unique `(organization_id, external_id)`                                                               |                                                                                                      | M2    |
| `templates`         | One per event + channel                                                                                                                                                             | unique `(organization_id, key, channel)`                                                              | `current_version >= 1`                                                                               | M2    |
| `template_versions` | Immutable versions; has `organization_id` (not in plan Section 6) for the composite FK                                                                                              | unique `(organization_id, template_id, version)`                                                      | `version >= 1`                                                                                       | M2    |
| `provider_configs`  | Provider per channel; `config_encrypted` = `version(1) ‖ iv(12) ‖ tag(16) ‖ ciphertext`, AES-256-GCM, AAD = version + organization id + channel + type (see `ProviderConfigCipher`) | unique `(organization_id, channel, priority)`                                                         |                                                                                                      | M2    |
| `preferences`       | Opt-in/out per user, category, channel                                                                                                                                              | unique `(organization_id, end_user_id, category, channel)`                                            |                                                                                                      | M2    |
| `notifications`     | One API request                                                                                                                                                                     | unique `(organization_id, idempotency_key)`; index `(organization_id, created_at)`                    | key and `request_fingerprint` both set or both NULL                                                  | M2    |
| `deliveries`        | One channel of a notification; `status` enum; `version` (optimistic concurrency guard); `error_code` (why it is in a failure status, M4)                                            | unique `(organization_id, notification_id, channel)`                                                  | `version >= 1`; `error_code` set exactly when `status` is `FAILED`, `RETRY_WAITING` or `DEAD_LETTER` | M2    |
| `delivery_events`   | Status timeline, append-only                                                                                                                                                        | index `(organization_id, delivery_id, created_at)`                                                    | `from_status IS DISTINCT FROM to_status`                                                             | M2    |
| `delivery_attempts` | One row per provider call (written by `SendNotification` from M4); `outcome` enum                                                                                                   | unique `(organization_id, delivery_id, attempt_no)`                                                   | `attempt_no >= 1`, `latency_ms >= 0`                                                                 | M2    |

**Seed** (`pnpm db:seed`, `src/database/seed.ts`): fixed-ID upserts, safe to rerun; refuses unless
`NODE_ENV` is `development` or `test`. Creates Acme Shop (`pro`) and Globex (`free`); end users Asha
(`user-42`) and Ravi (`user-43`) at Acme and `user-42` at Globex; Acme's `order-shipped` templates
for email and SMS, version 1; Acme's provider configs: email (`smtp`, Mailpit `127.0.0.1:1025`, from `notifications@acme.example`) and SMS (`mock_sms`, from `+15550109999`), both priority 1, encrypted with `PROVIDER_CONFIG_KEY` (`seedDemoProviderConfigs`, re-encrypted with a new IV on every run). Globex has no provider config. No members, API keys, notifications or deliveries.

Migrations: `20261129173405_init` (all tables above), `20261201180204_delivery_version`
(`deliveries.version`, default 1, and its CHECK), `20261208170045_template_versions_cascade`
(`template_versions → templates` FK becomes `ON DELETE CASCADE`, so deleting a template is one
atomic statement; `deliveries → template_versions` stays RESTRICT), `20261213080448_delivery_error_code`
(`deliveries.error_code`, backfilled for existing failure rows from their latest failure event's
reason prefix `"<code>: "`, else `unknown`; then the CHECK `deliveries_error_code_check`).

Not yet: `outbox_events` (M5), `inbox_messages` (M9). `_prisma_migrations` is Prisma's own history table.

## Kafka topics

_None yet (M5)._

## Redis keys

_None yet (M7)._

## Errors

Every error response is RFC 9457 problem details, `Content-Type: application/problem+json`
(`apps/api/src/http/`): `{ type: "about:blank", title, status, detail, code, requestId, errors? }`.
`title` is the HTTP status phrase; `detail` is for people; **`code` is the stable identifier
clients branch on**; `requestId` equals the `x-request-id` header and every log line of the
request. `errors: [{ pointer: "#/field", detail }]` (JSON Pointer, RFC 6901) only on invalid
input; `#` is the whole body, and each unknown field of a strict schema gets its own entry
(`#/emial`, "Unknown field"). One global filter (`ProblemDetailsFilter`, `APP_FILTER`) writes every error: `HttpProblem`
as thrown; a core `DomainError` with its status from `DOMAIN_ERROR_STATUSES` (unmapped → 500);
framework errors with a generic code; anything else → 500 with a generic detail, the real error
logged at error level. Nest's built-in exceptions are banned in `apps/api/src` by lint. Exception:
`GET /health/ready` keeps the Terminus body on 503.

| Code                               | Status | When                                                                      |
| ---------------------------------- | ------ | ------------------------------------------------------------------------- |
| `request.invalid_body`             | 400    | Body fails its schema; `errors` lists the fields                          |
| `request.malformed`                | 400    | Body cannot be parsed (not valid JSON)                                    |
| `request.too_large`                | 413    | Body over the parser limit (Express default 100 kB)                       |
| `request.rejected`                 | 4xx    | Any other framework-level refusal                                         |
| `route.not_found`                  | 404    | No route for this method and path                                         |
| `auth.unauthenticated`             | 401    | Missing or invalid credential (with `WWW-Authenticate`)                   |
| `auth.invalid_credentials`         | 401    | Login: unknown email or wrong password                                    |
| `auth.refresh_rejected`            | 401    | Refresh cookie missing, unknown, expired or revoked                       |
| `auth.origin_not_allowed`          | 403    | `/console/auth/*` called from an origin other than the dashboard          |
| `account.email_already_registered` | 409    | Sign-up with an email that already has an account (domain)                |
| `member.not_found`                 | 404    | Valid session for a member that no longer exists                          |
| `api_key.not_found`                | 404    | Unknown, malformed or another tenant's API key ID                         |
| `end_user.invalid_external_id`     | 400    | PUT with an externalId outside the allowed characters                     |
| `end_user.not_found`               | 404    | Unknown or impossible externalId, or another tenant's                     |
| `end_user.has_notifications`       | 409    | DELETE of an end user whom notifications point at (domain)                |
| `template.not_found`               | 404    | Unknown or malformed template ID, or another tenant's                     |
| `template_version.not_found`       | 404    | No such version (or not a plain number), or no such template              |
| `template.already_exists`          | 409    | Create with a key + channel the organization already has (domain)         |
| `template.version_conflict`        | 409    | Save with a `baseVersion` that is no longer current (domain)              |
| `template.in_use`                  | 409    | DELETE of a template deliveries were rendered with (domain)               |
| `template.subject_required`        | 400    | Email template without a subject (domain)                                 |
| `template.subject_not_allowed`     | 400    | SMS template with a subject (domain)                                      |
| `template.invalid_syntax`          | 400    | Subject or body not a valid template, or `{{{raw}}}` / partial (domain)   |
| `template.output_too_large`        | 400    | Preview renders past 1 000 (subject) / 512 KiB (body) characters (domain) |
| `notification.unknown_recipient`   | 400    | Send `to` an externalId with no end user in this organization (domain)    |
| `notification.no_templates`        | 400    | Send of an event with no template on the requested channels (domain)      |
| `internal_error`                   | 500    | Anything unexpected; details only in the log                              |

## Endpoints

| Method | Path                                       | App | Auth                    | Notes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| ------ | ------------------------------------------ | --- | ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GET    | `/health/live`                             | api | public                  | Liveness: `{"status":"ok"}`, checks nothing external; not request-logged                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| GET    | `/health/ready`                            | api | public                  | Readiness (Terminus shape). Postgres, Redis critical: down → 503 `error`. Kafka reported: down → 200 `degraded`. After SIGTERM → 503 `shutting_down`. Failures say only `unreachable`; the real error is logged once per state change. Not request-logged                                                                                                                                                                                                                                                                                                                                     |
| POST   | `/console/auth/register`                   | api | public                  | Body `{ organizationName (1–100), email, password }`. Password 15–256 characters (code points), no composition rules (NIST SP 800-63B-4). Creates the organization and its first member in one transaction; email trimmed + lowercased, unique across tenants. 201 `{ organizationId, memberId }`; 409 `account.email_already_registered` (known enumeration trade-off until email verification); 400 `request.invalid_body` with `errors[].pointer`, never echoing values                                                                                                                    |
| POST   | `/console/auth/login`                      | api | public                  | Body `{ email, password }`. 200 `{ accessToken, tokenType: "Bearer", expiresIn }` with `Cache-Control: no-store`, and sets the refresh cookie (below). 401 `auth.invalid_credentials` for an unknown email and a wrong password alike; an unknown email is still checked against a dummy hash so both take the hash's time                                                                                                                                                                                                                                                                    |
| POST   | `/console/auth/refresh`                    | api | public (refresh cookie) | No body; the `notifyx_refresh` cookie is the credential. 200 like login, with a new cookie; the old token is revoked (rotation). Reuse of a revoked token revokes its whole family and logs a warning. Any failure: 401 `auth.refresh_rejected` and the cookie is cleared                                                                                                                                                                                                                                                                                                                     |
| POST   | `/console/auth/logout`                     | api | public (refresh cookie) | No body; reads the `notifyx_refresh` cookie. Revokes every token of that login (its family), not other logins of the member, and clears the cookie. Always 204, also with no cookie or an unknown one. Access tokens already issued stay valid until `exp`                                                                                                                                                                                                                                                                                                                                    |
| GET    | `/console/me`                              | api | session                 | `Authorization: Bearer <access token>`. 200 `{ organizationId, memberId, email, organizationName }`: the IDs from the verified token, email and name read from Postgres scoped by that tenant (`findInOrganization`, `findById`). 401 with `WWW-Authenticate: Bearer realm="notifyx-console"`                                                                                                                                                                                                                                                                                                 |
| GET    | `/v1/me`                                   | api | apiKey                  | `Authorization: Bearer nx_live_…`. 200 `{ organizationId, apiKeyId }`: lets a developer check a key before integrating. 401 with `WWW-Authenticate: Bearer realm="notifyx-api"` for a missing, malformed, unknown, wrong or revoked key alike                                                                                                                                                                                                                                                                                                                                                 |
| POST   | `/console/api-keys`                        | api | session                 | Body `{ name (1–100, trimmed) }`. 201 `{ id, name, keyPrefix, createdAt, lastUsedAt: null, revokedAt: null, key }` with `Cache-Control: no-store`. `key` is the full key, returned only here; only its SHA-256 is stored                                                                                                                                                                                                                                                                                                                                                                      |
| GET    | `/console/api-keys`                        | api | session                 | 200 `{ items: [{ id, name, keyPrefix, createdAt, lastUsedAt, revokedAt }] }`, the tenant's keys (revoked included), newest first. Never the key or its hash                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| DELETE | `/console/api-keys/:id`                    | api | session                 | Revokes the key (row kept). 204, also if already revoked (first `revoked_at` kept). 404 `api_key.not_found` for an unknown or malformed ID and for another tenant's key                                                                                                                                                                                                                                                                                                                                                                                                                       |
| PUT    | `/v1/end-users/:externalId`                | api | apiKey                  | Upsert by the customer's own ID (1–128 of `A–Z a–z 0–9 . _ ~ @ : + -`). Body `putEndUserBodySchema` (`@notifyx/contracts`): `{ email?, phone?, locale?, timezone? }`, unknown fields rejected; full replace, omitted fields stored as null. 201 with `Location` when new, 200 when replaced (id and `createdAt` kept); response `{ externalId, email, phone, locale, timezone, createdAt }`, never our UUID. Email lowercased, locale canonical. 400 `request.invalid_body` / `end_user.invalid_external_id`. Atomic against parallel PUTs (`INSERT … ON CONFLICT DO NOTHING`, then `UPDATE`) |
| GET    | `/v1/end-users/:externalId`                | api | apiKey                  | 200 the end user, as PUT returns it. 404 `end_user.not_found` for an unknown or impossible ID and another tenant's                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| DELETE | `/v1/end-users/:externalId`                | api | apiKey                  | 204 deleted. 404 `end_user.not_found`. 409 `end_user.has_notifications` while notifications point at the person (FK `ON DELETE RESTRICT`; history kept)                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| POST   | `/v1/notifications`                        | api | apiKey                  | **Synchronous MVP; M5 makes it 202.** Body `sendNotificationBodySchema`: `{ to, event, payload?, channels? }`, unknown fields (incl. `organizationId`) rejected. Runs `SendNotification`; one delivery per channel with a current template. 201 `{ id, to, event, createdAt, deliveries: [{ id, channel, status: SENT\|FAILED, provider, errorCode }] }`, also when every delivery failed; payload not echoed; no `Location` until `GET /v1/notifications/:id` (step 6). 400 `request.invalid_body` / `notification.unknown_recipient` / `notification.no_templates`, nothing stored          |
| POST   | `/console/templates`                       | api | session                 | Body `createTemplateBodySchema` (`@notifyx/contracts`): `{ key, channel, category?, subject?, body }`, unknown fields rejected. `key` and `category`: lowercase slug (`a–z 0–9` joined by single `. _ -`, 1–100). Subject trimmed, 1–255; body 1–100 000 characters, not blank. 201 with `Location` and the detail view `{ id, key, channel, category, currentVersion: 1, createdAt, subject, body, updatedAt }`. 409 `template.already_exists`; 400 `template.subject_required` / `template.subject_not_allowed` / `request.invalid_body`                                                    |
| POST   | `/console/templates/preview`               | api | session                 | Body `previewTemplateBodySchema`: `{ channel, subject?, body, payload? }` (`templatePayloadSchema`: a JSON object, default `{}`, ≤ 32 levels deep). Renders unsaved text, stores and reads nothing (isolation-exempt). 200 `{ subject, body, missingVariables }`. 400 `template.subject_required` / `template.subject_not_allowed` / `template.invalid_syntax` / `template.output_too_large` / `request.invalid_body`                                                                                                                                                                         |
| GET    | `/console/templates`                       | api | session                 | 200 `{ items: [{ id, key, channel, category, currentVersion, createdAt }] }` by key, then channel; no text. Not paginated (tens of templates per tenant)                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| GET    | `/console/templates/:id`                   | api | session                 | 200 the detail view (current version's `subject`, `body`; `updatedAt` = when it was saved). 404 `template.not_found`                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| POST   | `/console/templates/:id/versions`          | api | session                 | Save an edit. Body `{ baseVersion, subject?, body }` (key, channel, category cannot change). 201 with `Location: …/versions/N+1` and the detail view; the new version is live at once. 409 `template.version_conflict` if `baseVersion` is not current (also under a race: conditional `UPDATE`). 404 `template.not_found`                                                                                                                                                                                                                                                                    |
| GET    | `/console/templates/:id/versions`          | api | session                 | 200 `{ items: [{ version, subject, body, createdAt }] }`, newest first. 404 `template.not_found`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| GET    | `/console/templates/:id/versions/:version` | api | session                 | 200 one version. `:version` must match `^[1-9]\d{0,8}$`. 404 `template_version.not_found`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| DELETE | `/console/templates/:id`                   | api | session                 | 204: template and all versions (cascade). 404 `template.not_found`. 409 `template.in_use` once a delivery points at one of its versions (FK RESTRICT; nothing deleted)                                                                                                                                                                                                                                                                                                                                                                                                                        |

Auth (gateway module, `apps/api/src/gateway/`): a global guard that **denies by default**. Every
route declares `@Public()`, `@SessionAuth()` (console, `/console/*`) or `@ApiKeyAuth()` (public API,
`/v1/*`). No declaration → 500 and an error log; failed authentication → 401 with the same body
for every reason; an authenticator error → 500. Each strategy asks only its own authenticator
(`SESSION_AUTHENTICATOR`, `API_KEY_AUTHENTICATOR`), which returns a `TenantContext`
(`organizationId` + member or API-key actor, defined in core); controllers get it only through
`@Tenant()`. A 401 carries the strategy's `WWW-Authenticate` challenge. In the Auth column below,
`public` means `@Public()` and `session` means `@SessionAuth()`.

Session (`gateway/session/`): `BearerSessionAuthenticator` reads `Authorization: Bearer <token>`
(scheme case-insensitive). The token is a JWT signed by `AccessTokens` with jose: header
`alg: HS256`, `typ: at+jwt`; claims `iss` `notifyx-api`, `aud` `notifyx-console`, `sub` member ID,
`org` organization ID, `iat`, `exp` (`ACCESS_TOKEN_TTL_SECONDS`). Verification pins the algorithm
to HS256, requires typ, iss, aud, exp, iat and sub, uses the `Clock` port and a 5 s clock
tolerance. No database lookup, so a token stays valid until `exp` even if the member is removed.
API keys (`gateway/api-keys/api-key.authenticator.ts`) use the same Bearer header: shape and
checksum checked first (no query), then `findByPrefix`, then SHA-256 compared with
`crypto.timingSafeEqual`, then revoked keys refused (logged as a warning). Actor
`{ kind: 'apiKey', apiKeyId }`. `last_used_at`: `LastUsedRecorder` writes at most once per key per
60 s per process, not awaited by the request; a failed write is logged, never fails the request.

Refresh tokens (`gateway/session/refresh-tokens.ts`, table `refresh_tokens`): 32 random bytes
(base64url, 43 characters), stored only as SHA-256; one family per login. Cookie
`notifyx_refresh`: `HttpOnly`, `SameSite=Strict`, `Path=/console/auth`, `Secure` unless
`NODE_ENV=development`, `Expires` = the row's `expires_at`. Rotate: read, check, revoke and
insert in one transaction; a revoked token presented again, or losing the revoke race, revokes
the family. Logout revokes the presented token's family.

API keys (`gateway/api-keys/`, table `api_keys`): format
`nx_live_<prefix 12>_<secret 43><checksum 6>`, all base62 (`0-9A-Za-z`), 70 characters. The
prefix (`nx_live_` + 12 random characters, stored as `key_prefix`) is unique and safe to show.
The secret is 43 characters of rejection-sampled CSPRNG output (≥ 256 bits). The checksum is the
CRC32 (`node:zlib`) of everything before it as 6 base62 digits: catches typos without a database
query; not a security control. Stored: SHA-256 of the whole key (base64url). Managed only with a
session, never with an API key.

CSRF (`gateway/session/dashboard-origin.guard.ts`): every `/console/auth/*` route requires the
`Origin` header to equal `DASHBOARD_ORIGIN` exactly, else 403 (a missing or `null` Origin is
refused too). Together with `SameSite=Strict` this covers refresh, logout and login CSRF.

CORS: only `DASHBOARD_ORIGIN` may read responses from a browser; `x-request-id` is exposed to it; preflights cached 600 s; credentials allowed (`Access-Control-Allow-Credentials: true`) so the dashboard can send and receive the refresh cookie.

Every API response carries `x-request-id`: the caller's value if it matches `^[A-Za-z0-9-]{1,128}$`, otherwise a new UUID.
