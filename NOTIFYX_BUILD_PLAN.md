# NotifyX: Build Plan v4 (for Claude Code)

> Put this file at the repo root. Claude Code reads it and works from it.
> Owner: Vijay (full-stack, Next.js + NestJS, ~2 years experience, preparing for a job switch). He knows system design in theory and is here to learn it **in practice**.
> **Claude Code writes the code and teaches it. Vijay learns how production-grade code is designed and written.** Vijay does not do line-by-line reviews, so Claude Code owns code quality.
> This is a **learning project, not a real-world SaaS.** Build only what teaches something. Skip anything that exists purely to look like a product.

### Changelog v3 → v4
1. **Working model:** Claude writes, explains and self-reviews. Every step ends with a walkthrough (Section 3.1).
2. **Data model:** a `notification` (one request) now fans out into **`deliveries`** (one per channel). Status lives on deliveries. Added `payload`, `category`, `critical`, `template_versions`, `delivery_events`, idempotency request fingerprint, and encrypted provider credentials.
3. **State machine** redefined per delivery, with `SCHEDULED`, `SUPPRESSED` and `CANCELED` added. `FAILED` (final, non-retryable) is now separate from `DEAD_LETTER` (retries exhausted, replayable).
4. **Honest guarantees:** no more "exactly one delivery" claims. Records are exactly-once and sends are at-least-once. See M5.
5. **Milestones reordered:** Kafka + outbox is now **M5**, reliability **M6**, Redis gateway hardening **M7**. Basic idempotency (Postgres unique key) moves into M4.
6. **Design gaps closed:** Unit of Work (transaction) port in M2; dependency rule enforced by a tool; Kafka client chosen in M1 (readiness already needs it); cookie/CSRF decision in M3; OpenAPI docs in M4; outbox cleanup in M5.
7. **Scope:** MongoDB sharding stretch removed (sharding is explained, not built). OpenTelemetry is now required. New stretch: outbound customer webhooks (M12). MCP is now M13.
8. **Resume checkpoint** after M6. Realistic timeline is 25 to 30 weeks.

### Changelog v4 → v4.1
M5 step 4 deliveries go `PENDING` → `QUEUED` (same transaction) → `PROCESSING`; M9 step 3 and Section 7.3 use NotifyX-issued subscriber tokens from `POST /v1/subscriber-tokens`; Section 6 adds `deliveries.scheduled_at`, `outbox_events` organization_id / end_user_id / trace_id, `delivery_attempts.organization_id`, and a note on `refresh_tokens` scoping; Section 2 makes RLS an M10 stretch; M10 step 3 notes `unique (notification_id, channel)` must include the partition key; M0 and `CLAUDE.md` instructions confirmed not to state a rule count.

---

## 0. How this plan works

**For Vijay**
- Work one milestone at a time (Section 9). Never ask for "the whole project".
- Every session has the same shape: **learn one concept → Claude builds one small step → walkthrough → check it really works → write 3 lines of notes** (Section 8).
- Setup is one short session (M0). There are no skills, agents or hooks to configure.

**For Claude Code**
- This file is the source of truth for scope, stack, architecture and order of work. Read Sections 1 to 7 before any change, then the current milestone.
- If this plan conflicts with the code, a library's real behaviour or the official docs, stop and say so. Do not guess.
- Do not build ahead of the current milestone.
- Nobody reviews your diff line by line. **Self-review every change** against Section 7.1 before presenting it, and point out anything you are unsure about.

---

## 1. Product

**NotifyX** is a small multi-tenant notification platform (a mini Novu / Courier). A developer signs up, gets an API key, defines templates and sends notifications (email, SMS, push, in-app) through a REST API. NotifyX delivers them asynchronously with retries, provider failover, rate limiting, preferences, scheduling, digests and live status in a dashboard.

Goals, in priority order:
1. **Learn production-grade backend and system design by building it:** architecture, patterns, distributed-systems basics, failure handling.
2. **Make it work end to end locally:** sign up, send an email through the API, see it arrive in a local inbox (Mailpit), watch its status live.

| Actor | What they do |
|---|---|
| Developer (tenant member) | Uses the dashboard: API keys, templates, logs, analytics |
| Customer application | Calls the public API with an API key |
| End user (recipient) | Receives notifications, sets preferences, sees the in-app inbox |

### 1.1 How a customer uses NotifyX (the whole flow in one place)
1. A developer at "Acme Shop" signs up on the NotifyX dashboard and creates an **API key** (shown once).
2. They create **templates** for an event, for example `order-shipped`: an email template and an SMS template, with variables like `{{name}}` and `{{orderId}}`.
3. Acme's **backend** calls `POST /v1/notifications` with the key, the event name, the recipient and the variables. NotifyX answers **202 Accepted** with an id right away.
4. NotifyX then works in the background. It stores the request (Postgres), publishes an event (outbox → Kafka), and a worker decides which channels to use (templates, preferences, quiet hours). It renders each message and sends it through a provider, retrying and failing over if needed.
5. Acme sees the status in the dashboard (live), or through `GET /v1/notifications/:id`. Their end users get the email or SMS, and in-app messages appear in a bell widget in Acme's frontend.

Field names and URLs are decided in the milestones. This section only fixes the shape of the flow.

---

## 2. Scope

**Build:** milestones M1 to M11 (Section 9).

**Not building (learning project):** billing or plans management, email verification, password reset, roles and permissions, audit logs, multi-region, Kubernetes, service mesh, many microservices, event sourcing, schema registry, GraphQL, a second database for sharding, anything that only makes it look like a product. Keep it **a modular monolith plus a worker process.** Split further only for a clear, explained reason.

**Stretch (only after M11):** M12 outbound customer webhooks; M13 MCP server. Do not scaffold any of these earlier.

**M10 stretch:** Row-Level Security, done during M10 if time allows.

**The dashboard is not the point.** Keep it plain: a component library and no design polish. Backend depth is where the learning is.

---

## 3. Working agreement for Claude Code

### 3.1 Teaching mode
1. **Explain before building.** For every non-trivial piece, explain the problem, the options, your choice and its trade-off, in plain language, then write the code.
2. **Small steps.** One understandable change at a time (one use case, one adapter, one migration). The project stays runnable after every step.
3. **Name the concept.** When you apply a pattern (Strategy, Outbox, Cache-aside, DIP, ...) say its name and why it fits here.
4. **Walkthrough after every step.** Cover the files changed and their role; how one request or message flows through the new code; the 3 to 5 lines that matter most; what would break in production without them; and one question to check understanding.
5. **Predict, then run.** Before running a test or failure experiment, say what you expect. Then compare with what happened.
6. **Decisions live in the conversation and the journal.** When a real choice exists (for example which Kafka client), explain the options and trade-offs, let Vijay decide, and Vijay writes one line in his journal: chosen, rejected, why. No separate decision-record files.

### 3.2 Truthfulness rules
1. **Verify before using any library or API.** Check the installed version and the current official docs. Never code against a remembered API. State the version you verified.
2. **Do not invent** tables, topics, endpoints, env vars or config keys. If one is needed, add it to `docs/ARCHITECTURE.md` in the same change.
3. **Inspect before editing.** Read existing code first and follow its conventions. Do not duplicate logic.
4. **Run it.** After every step run typecheck, lint, tests and the relevant command (migration, compose, curl). Report real output. Never say something works without running it.
5. **Say "I don't know" or "I couldn't verify"** instead of guessing. If a requirement is ambiguous, ask one short question.
6. **No silent architecture changes.** If a decision here looks wrong, say so and wait for approval.
7. **Never fabricate benchmark numbers.** Report only measured results, with the method and machine.
8. **No secrets** in the repo, logs, notes or chat output.
9. **Do not overclaim guarantees.** Say "at-least-once" or "exactly-once record" precisely. Never claim exactly-once delivery to an external provider.

---

## 4. Tech stack

**Version rule:** use the latest **stable** version of each tool that works with the others. Pin through the lockfile and image tags (never `latest`). Record the exact versions in `docs/ARCHITECTURE.md`, with a one-line reason for any deliberate exception (for example "newest X not yet supported by the linter"). Verify against official docs, not memory.

| Concern | Choice | Why |
|---|---|---|
| Language | TypeScript (strict) everywhere | Shared contracts across API, worker, dashboard |
| Monorepo | pnpm workspaces. No Turborepo unless builds are measurably slow | Keep tooling small |
| API | NestJS | DI, modules, guards and interceptors map to gateway concepts |
| Worker | NestJS standalone application (no HTTP) | Same code, separate process, scales independently |
| Dashboard | Next.js (App Router), Tailwind, a component library, TanStack Query | Enough UI to demo |
| Primary DB | **PostgreSQL** | Transactions, constraints, partitioning, row locking |
| DB access | Prisma, with raw SQL where needed (outbox `SKIP LOCKED`, partitions). Verify what the chosen version supports before relying on it | Productivity plus an escape hatch |
| Broker | **Kafka**, one broker, **KRaft** (no ZooKeeper), Kafka UI | Local and free; learn partitions, keys, consumer groups, offsets |
| Kafka client | **Decided in M1** (readiness checks Kafka). Compare maintained Node clients (maintenance status, licence, native-addon install needs), explain the trade-off, Vijay picks | Avoid abandoned libraries |
| Redis | Docker | Defined roles only (Section 5.4) |
| Real-time | **SSE** (dashboard status stream) and **WebSocket** (in-app bell) | Right protocol for each job |
| Local email | **Mailpit** (SMTP sink and web UI) | Real SMTP flow without paid services |
| Auth | Console: email and password (argon2id), short-lived JWT access token plus rotating refresh token in an httpOnly cookie. Public API: API keys | Two strategies, one gateway |
| Validation | zod, shared from `packages/contracts` | One source of truth |
| API docs | OpenAPI generated from the zod schemas (M4) | A public API needs docs; no hand-written duplicate |
| Logging | pino, JSON, correlation IDs | Observability from the start |
| Tracing and metrics | OpenTelemetry, Prometheus, Grafana (M11) | See one request across API, Kafka and worker |
| Testing | Jest, Supertest, **Testcontainers** for Postgres/Redis/Kafka, k6 for load | Real integration tests, not only mocks |
| CI | GitHub Actions: lint, typecheck, test, build | Basic but real |
| Infra | Docker Compose only | No paid services |

---

## 5. Architecture

### 5.1 System view

```text
 Customer app ──(API key)──▶ ┐
                             │   ┌──────────────── NestJS API (modular monolith) ────────────────┐
 Dashboard ──(session)─────▶ │   │ GATEWAY MODULE: auth, tenant resolution, rate limit,          │
     ▲  ▲                    │   │                 idempotency, edge validation                  │
     │  │ SSE / WebSocket    │   │ Feature modules: templates, end users, notifications, ...     │
     │  └────────────────────┤   └────────────────────────────┬──────────────────────────────────┘
     │                       │                                │ one DB transaction
     │                       │                                ▼
     │                       │                    PostgreSQL: notifications + outbox_events
     │                       │                                │  (source of truth)
     │                       │                      Outbox relay (worker)
     │                       │                                ▼
     │                       │   Kafka ─▶ routing (creates deliveries) ─▶ channel topics (email | sms | push | in-app)
     │                       │                                         │
     │                       │                   Worker consumers, one group per channel
     │                       │                                         │ provider ports / adapters
     │                       │                                         ▼
     │                       │              Providers: Mailpit SMTP, mock SMS/push, flaky test provider
     └── Redis pub/sub ◀─────┴──────────── status events ─────────────┘
          Redis also: rate limiting, cache, idempotency fast path
```

### 5.2 Principles
- **Postgres is the source of truth.** Kafka moves events. Redis accelerates and coordinates. Neither is ever the only record of a notification.
- **Core + adapters (pragmatic hexagonal).** Domain and use cases do not import NestJS, Prisma, Kafka, Redis, HTTP or provider SDKs. They depend on **ports** (interfaces); adapters implement them; NestJS wires them together. Multi-row atomic work goes through a **Unit of Work (transaction) port**, never a Prisma transaction inside `core`.
- **The gateway is a module inside the monolith.** It is the only place for authentication, tenant resolution, rate limiting, idempotency and edge validation. Feature modules receive an already-authenticated, tenant-scoped context.
- **At-least-once delivery plus idempotent consumers.** Duplicates are expected and made harmless. Database records are exactly-once (unique constraints). Sends to external providers are at-least-once: a crash between "provider accepted" and "we recorded it" can cause a resend. Keep that window small, and pass provider idempotency keys where a provider supports them.
- **No dual writes.** Never "write to the DB, then publish to Kafka" as two independent steps. Use the transactional outbox (M5).

### 5.3 Repository layout

```text
notifyx/
├── apps/
│   ├── api/             NestJS HTTP: gateway module + feature modules
│   ├── worker/          NestJS standalone: consumers, outbox relay, scheduler
│   └── dashboard/       Next.js developer console
├── packages/
│   ├── core/            Entities, state machine, use cases, PORTS (no framework imports)
│   ├── infrastructure/  Adapters: Prisma repositories, Redis, Kafka, providers
│   └── contracts/       Shared zod schemas: REST DTOs, Kafka event envelopes
├── infra/docker/        compose file and service config
├── docs/
│   ├── ARCHITECTURE.md  versions, tables, topics, Redis keys, endpoints (one living file)
│   └── journal/         your notes, one file per milestone
├── .github/workflows/
├── CLAUDE.md
└── NOTIFYX_BUILD_PLAN.md
```

### 5.4 Redis responsibilities (fixed list)
1. Rate limiting: atomic token bucket in a Lua script (M7).
2. Cache-aside for templates and provider configs (M7), and preferences (M8).
3. Idempotency fast path (M7). The Postgres unique constraint is the truth.
4. Pub/Sub for status events to SSE and WebSocket fan-out (M9).
5. Digest buffer or scheduling help, only in M8 and only if justified.

### 5.5 Kafka design (initial)
- **Event envelope** (versioned, validated in `contracts`): `eventId, type, version, occurredAt, organizationId, traceId, payload`.
- **Topics:** `notification.requested`, `notification.email`, `notification.sms`, `notification.push`, `notification.inapp`, `notification.status`, retry tiers, DLQ. Create a topic only when its milestone needs it.
- **Partition key:** `organizationId:endUserId`. Claude Code must explain why not only `organizationId` (hot-tenant partition) and why not random (loses per-recipient ordering, which digests need).
- **Consumer groups:** one per channel worker, scaled independently.

### 5.6 Delivery lifecycle (state machine)

A **notification** is the customer's request. It has no status of its own; the dashboard derives a summary from its deliveries. Each **delivery** (one channel of one notification) moves through this state machine:

```text
 SCHEDULED ─▶ PENDING ─▶ QUEUED ─▶ PROCESSING ─▶ SENT ─▶ DELIVERED
     │           │                   │   ▲          │
     ▼           ▼                   ▼   │          ▼
  CANCELED   SUPPRESSED / CANCELED  RETRY_WAITING  FAILED (provider reported bounce)
                                     │
                     PROCESSING ─────┼──▶ FAILED       (non-retryable error)
                                     └──▶ DEAD_LETTER  (retries exhausted / poison) ─▶ QUEUED (manual replay)
```

| From | Allowed to |
|---|---|
| SCHEDULED | PENDING, CANCELED |
| PENDING | QUEUED, SUPPRESSED, CANCELED, PROCESSING (**sync MVP in M4 only; removed in M5**) |
| QUEUED | PROCESSING |
| PROCESSING | SENT, RETRY_WAITING, FAILED, DEAD_LETTER |
| RETRY_WAITING | PROCESSING |
| SENT | DELIVERED, FAILED |
| DEAD_LETTER | QUEUED (manual replay) |
| DELIVERED, FAILED, SUPPRESSED, CANCELED | final |

Rules:
- Transitions live in one domain function in `packages/core`. Invalid transitions throw.
- Every transition writes a row to `delivery_events` (from, to, reason, timestamp) in the same transaction. **Nothing else writes `status`.**
- A failed *attempt* is recorded in `delivery_attempts`. `FAILED` as a status means the *delivery* is finished and will not be retried.
- `DELIVERED` needs a provider callback. Mailpit has none, so the mock providers simulate one.

---

## 6. Domain model (initial; extend only when a milestone requires)

| Table | Key columns and notes |
|---|---|
| `organizations` | id, name, plan (static tier that drives rate limits) |
| `members` | id, organization_id, email, password_hash (argon2id) |
| `refresh_tokens` | id, member_id, token_hash, family_id, expires_at, revoked_at |
| `api_keys` | id, organization_id, name, key_prefix, key_hash, last_used_at, revoked_at |
| `end_users` | id, organization_id, external_id (unique per org), email, phone, locale, timezone |
| `templates` | id, organization_id, key (the event name), channel, category, current_version; unique (org, key, channel) |
| `template_versions` | id, template_id, version, subject, body, created_at. **Immutable**; editing a template creates a new version |
| `provider_configs` | id, organization_id, channel, type, priority, config_encrypted (AES-256-GCM, key from env), enabled |
| `preferences` | id, organization_id, end_user_id, category, channel, enabled |
| `notifications` | id, organization_id, end_user_id, event, payload (JSON variables), category, critical, idempotency_key + request_fingerprint (unique per org on key), scheduled_at, created_at |
| `deliveries` | id, organization_id, notification_id, channel, status, template_version_id, provider, scheduled_at, created_at, updated_at; unique (notification_id, channel) |
| `delivery_events` | id, organization_id, delivery_id, from_status, to_status, reason, created_at. Feeds the timeline and SSE replay |
| `delivery_attempts` | id, organization_id, delivery_id, provider, attempt_no, outcome, error_code, retryable, latency_ms, created_at |
| `outbox_events` | id, organization_id, end_user_id, aggregate_id, type, payload, trace_id, created_at, published_at (M5) |
| `inbox_messages` | id, organization_id, end_user_id, title, body, read_at, created_at (M9) |

`refresh_tokens` has no `organization_id` column; it is tenant-scoped through `member_id`.

**How channels are chosen:** a request names an `event`. Each channel that has a template for that event becomes a delivery, unless the request narrows `channels` or (from M8) a preference or quiet-hours rule suppresses it.

Rules: every tenant-owned table has `organization_id` and composite indexes lead with it. Every query is tenant-scoped from the **authenticated context, never from a client-supplied tenant id**. Every schema change is a migration.

---

## 7. Standards

### 7.1 Code practices (apply everywhere)
- **Types:** strict TypeScript; no `any` (use `unknown` and narrow); no non-null assertions to silence errors.
- **Design:** small functions with one job; depend on interfaces, not concrete classes; pass dependencies in through constructors; no hidden globals or singletons.
- **Naming:** names say what a thing is or does; no abbreviations that need explaining; no magic numbers (name constants and put tunables in config).
- **Errors:** typed domain errors in `core`, mapped to HTTP responses at the edge; never swallow an error; never return `null` to mean "something failed".
- **Boundaries:** validate every input at the edge (HTTP body, Kafka message, env). Everything inside can trust validated types.
- **Async code:** every network call has a timeout; no unbounded loops or queues; shut down cleanly (finish in-flight work).
- **Data:** parameterised queries only; transactions around multi-row writes; migrations are append-only.
- **Tests:** test behaviour, not implementation; one reason to fail per test; names read as sentences ("rejects a transition from SENT to QUEUED"); real databases through Testcontainers for integration tests; no sleeping to wait for async work, poll with a timeout.
- **Comments:** explain *why*, not *what*. Delete dead code.
- **Commits:** small, conventional messages (`feat:`, `fix:`, `test:`, `docs:`, `refactor:`), each leaving the project green.

### 7.2 API
- Two surfaces: public `/v1/*` (API key) and console `/console/*` (session). One gateway, two auth strategies.
- Consistent problem+json errors with stable codes and a request ID in every response.
- Keyset (cursor) pagination for lists, never offset on large tables.
- `POST /v1/notifications` returns **202 Accepted** with the notification id once async (M5) and never waits for the provider.
- `Idempotency-Key` header: same key with the same body returns the original response; same key with a different body returns 422.
- Rate-limit headers (`X-RateLimit-*`, `Retry-After` on 429).
- OpenAPI spec generated from `contracts` and served by the API.

### 7.3 Security basics
- Passwords: argon2id. API keys: high-entropy random, **hash only** at rest, constant-time compare, prefix for lookup, shown once. Refresh tokens: rotated, hashed, reuse detection.
- Cookies: httpOnly, Secure (outside local), an explicit SameSite choice, and a CSRF decision for cookie-authenticated endpoints (or same-origin through a Next.js proxy). Explain the choice in M3.
- Provider credentials encrypted at rest (AES-256-GCM, key from env, never logged).
- In-app subscriber tokens: the customer's backend calls `POST /v1/subscriber-tokens` with its API key; NotifyX returns a short-lived token signed with a single server-side secret and scoped to `organizationId:endUserId`; the WebSocket gateway verifies it. The customer manages no signing secret.
- Templates rendered with a logic-less, escaping engine (no code execution).
- Tenant isolation tested explicitly: Tenant A cannot read or write Tenant B's data, even by guessing IDs.
- Never log secrets, raw keys, tokens or full PII. Helmet and strict CORS. Request body size limits.

### 7.4 Observability and testing
- pino JSON logs from M1; a correlation ID flows API, outbox, Kafka headers, worker. `/health/live` checks nothing external; `/health/ready` reports dependencies without leaking hostnames or raw errors.
- Testing pyramid: unit (domain, state machine, routing, retry math) → integration with Testcontainers → end-to-end → failure tests (M6) → load tests (M11).

---

## 8. How Vijay learns while building (the daily loop)

Each milestone lists a **Learn first** queue. That queue is your topic list: **take the next concept each session, so you learn at least one thing every day**, even when the code step is small.

**Where concepts are explained:** your **Learning Guide** page (the claude.ai artifact). It holds project-agnostic tutorials on system design concepts (queues, Kafka, caching, rate limiting, and so on) with topics, subtopics, diagrams and interview questions. When a concept in the queue isn't on the page yet, ask for it in the claude.ai chat and it is added. In Claude Code, you only ask how the concept shows up in *this* code.

**A 1 to 2 hour session**

| Minutes | What | How |
|---|---|---|
| 20 | **Read one concept** from the milestone's queue | Read its topic on the Learning Guide. Mark it done only when you could explain it to someone |
| 40 to 80 | **Build one step** | Claude Code explains the design, writes the code, then walks you through it (Section 3.1, rule 4). Ask about anything you can't explain |
| 10 | **Check it for real** | Run the command or test yourself. Watch it work, and watch it fail once on purpose |
| 10 | **Notes** | Three lines in `docs/journal/Mx.md`: what I built, what surprised me, what I still don't understand |

**Rules that protect the learning**
- If you can't explain a piece of code in two sentences, don't move on. Ask for a simpler explanation or a smaller example.
- Before any failure experiment, **write down your prediction**, then run it. The gap between prediction and result is where the learning is.
- Once a week, pick one design decision and explain it **out loud, without notes**, as if in an interview.
- Start a fresh Claude Code session for each step. `CLAUDE.md` and this plan carry the context, so it is cheaper and keeps answers sharp.

**Milestone close (every time):** run the "Done when" demo yourself → answer the teach-back questions in your own words → write the journal entry → tag the milestone.

**If you fall behind:** drop optional items in this order: M13, M12, M8 digests, RLS. Never drop the M6 failure tests or the M10 and M11 measurements.

---

## 9. Milestones

Pacing assumes 1 to 2 hours a day. A realistic total is **25 to 30 weeks.** Estimates are guidance, not promises.

| # | Milestone | Est. | Demo at the end |
|---|---|---|---|
| M0 | Minimal setup | 1 session | Claude Code can state the rules and current milestone |
| M1 | Foundation + infra | 1.5 wk | One command starts infra; API, worker, dashboard boot; health reflects reality |
| M2 | Domain + database | 1.5 wk | State machine tested; migrations apply cleanly; dependency rule enforced |
| M3 | Auth, multi-tenancy, API keys | 2 wk | Sign up, log in, create a key; isolation tests pass |
| M4 | Synchronous notification MVP + dashboard v1 | 2.5 wk | Send an email by API; see it in Mailpit and the dashboard |
| M5 | Async with Kafka + transactional outbox | 2.5 wk | API returns 202; worker delivers; crash-safe |
| M6 | Reliability + channel workers | 2.5 wk | Provider failure demo: retry, breaker, failover, DLQ |
| ★ | **Resume checkpoint** | 3 days | README, diagram, recorded failover demo |
| M7 | Gateway hardening with Redis | 1.5 wk | Rate limiting, caching, full idempotency proven |
| M8 | Preferences, routing, scheduling, digests | 2.5 wk | Scheduled and digested notifications |
| M9 | Real-time (SSE + WebSocket) + in-app inbox | 2 wk | Live status in dashboard; bell updates instantly |
| M10 | Data scale: indexing, partitioning, analytics | 2 wk | EXPLAIN before/after; analytics on large data |
| M11 | Observability, load testing, wrap-up | 2 wk | Metrics, traces, k6 report, README a stranger can follow |
| M12 | (Stretch) Outbound customer webhooks | optional | Signed status webhooks with retries |
| M13 | (Stretch) MCP server | optional | Agent answers "why did deliveries fail?" |

Each milestone has: **Learn first**, **Build**, **Prove it**, **Done when**, **Teach-back**.

---

### M0: Minimal setup (one session)
**Goal:** Claude Code can work on this repo correctly. Nothing more.

**Build**
1. `git init`, a `.gitignore` that excludes `.env*` (except `.env.example`), and commit this plan. The repo is private for now. It goes **public** later for the resume, so keep secrets out of git history from the first commit.
2. Claude Code proposes a **short `CLAUDE.md`** (under 80 lines): what NotifyX is, the working model, the hard rules below, the current milestone, real commands as they appear, a pointer to this plan. Vijay approves it.
3. Minimal permission settings: deny reading `.env*`; ask before `git push` or destructive git commands.
4. Create `docs/ARCHITECTURE.md` (empty headings: versions, tables, topics, Redis keys, endpoints) and `docs/journal/`.

**Hard rules to put in `CLAUDE.md`**
1. Postgres is the source of truth; Kafka and Redis are never the only record.
2. `packages/core` imports no framework, ORM, Kafka, Redis or HTTP library. Transactions go through the Unit of Work port.
3. Authentication, tenant resolution, rate limiting and idempotency live only in the gateway module.
4. `organization_id` always comes from the authenticated context, never from client input.
5. Delivery `status` changes only through the state machine, and every change writes a `delivery_events` row.
6. Never store raw API keys or plaintext provider credentials; never log secrets or tokens.
7. Every schema change is a migration. Every new table, topic, Redis key or endpoint goes into `docs/ARCHITECTURE.md` in the same change.
8. Follow the code practices in Section 7.1 of the plan. Do not build ahead of the current milestone.
9. Claude writes and self-reviews the code; end every step with a walkthrough (Section 3.1).

**Done when:** a fresh Claude Code session, given only the repo, states these rules and the current milestone correctly.

**Do not set up:** skills, subagents, hooks, decision-record files. They are not needed for learning.

---

### M1: Foundation + infra
**Learn first (one per day):** 1) monorepo workspaces; 2) 12-factor config and failing fast on bad env; 3) Docker networking, ports and healthchecks; 4) how Kafka clients connect (bootstrap, then advertised listeners) and why KRaft; 5) liveness vs readiness; 6) structured logging and correlation IDs.

**Build (one step per session)**
1. pnpm workspace, shared strict tsconfig, ESLint, Prettier.
2. `infra/docker/docker-compose.yml`: Postgres, Redis, Kafka (KRaft), Kafka UI, Mailpit. Healthchecks, named volumes, pinned image tags.
3. `apps/api`: validated config (fail fast), pino logging with request IDs, `/health/live`.
4. **Kafka client decision** (options, trade-offs, Vijay picks), then `/health/ready` checking Postgres, Redis and Kafka (Postgres and Redis critical; Kafka reported).
5. `apps/worker`: standalone context that boots, connects, logs and shuts down cleanly.
6. `apps/dashboard`: layout shell and a status page that calls the API.
7. `.env.example`, root `pnpm dev` and `pnpm infra:up` scripts, GitHub Actions (lint, typecheck, test, build).

**Prove it:** stop Redis and watch `/health/ready` change; start the API with a missing env var and read the error; run a Kafka connection test five times, not once.

**Done when:** one command brings up infra; all three apps run; readiness reflects real dependency state; CI is green.

**Teach-back:** Why validate config at boot? Liveness vs readiness: what breaks if liveness checks the database? Why do Kafka clients need advertised listeners? Why pin image tags?

---

### M2: Domain + database
**Learn first:** 1) hexagonal architecture and the dependency rule; 2) state machines and invariants; 3) relational modeling for multi-tenant data; 4) indexes and composite index column order; 5) migrations; 6) unique constraints as a correctness tool; 7) Unit of Work and transaction boundaries.

**Build**
1. `packages/core`: entities, value objects, `DeliveryStatus` with the transition table (Section 5.6), domain errors, repository ports, and a **Unit of Work port** (run several repository writes atomically without `core` knowing about Prisma).
2. Prisma schema for the Section 6 tables (excluding outbox and inbox), migrations, seed script.
3. `packages/infrastructure`: repository adapters and the Prisma-backed Unit of Work implementing the ports.
4. Composite indexes leading with `organization_id`; unique constraints (`org + external_id`, `org + idempotency_key`, `notification + channel`).
5. Enforce the dependency rule with a tool (dependency-cruiser or an ESLint import restriction, Claude Code compares them) that fails CI when `core` imports a framework.
6. Unit tests for every valid and invalid transition; integration tests for repositories and the Unit of Work (rollback on failure) with Testcontainers.

**Prove it:** violate each unique constraint on purpose; make `core` import Prisma and watch CI fail; make a Unit of Work throw halfway and confirm nothing was written.

**Done when:** `core` has zero framework imports (enforced in CI); invalid transitions are impossible through the public API; every transition writes a `delivery_events` row.

**Teach-back:** Why must `core` not import Prisma? How does a use case run a transaction without knowing the ORM? What does an index on `(organization_id, created_at)` serve, and what does it not? Where could `status` still be corrupted today? Why is a unique constraint stronger than an application check?

---

### M3: Auth, multi-tenancy, API keys
**Learn first:** 1) password hashing (why argon2id, not SHA); 2) JWT access tokens vs refresh tokens; 3) refresh rotation and reuse detection; 4) API key design (prefix, hash, show once, constant-time compare); 5) tenant context propagation (request-scoped or AsyncLocalStorage); 6) authentication vs authorization; 7) cookies, SameSite and CSRF.

**Build**
1. Gateway skeleton: `TenantContext`, guards for session auth and API-key auth.
2. Console auth: register (creates organization and member), login, refresh with rotation and reuse detection, logout. Decide and implement the cookie and CSRF approach (Section 7.3).
3. API keys: generate (`nx_live_<prefix>_<secret>`, shown once), list (prefix only), revoke; lookup by prefix then hash compare; `last_used_at` updated without slowing requests.
4. Dashboard: sign up, log in, protected layout, API keys page.
5. **Tenant isolation test suite:** for every resource endpoint, Tenant A cannot reach Tenant B by guessing IDs.

**Prove it:** grep the database and logs for a raw key (must find nothing); replay an old refresh token and confirm the whole family is revoked; read another tenant's resource with a valid key; attempt a cross-site request against a cookie endpoint.

**Done when:** isolation tests pass for all endpoints; raw keys never appear in DB or logs; refresh reuse revokes the family.

**Teach-back:** Why SHA-256 for API keys but argon2id for passwords? What does refresh rotation protect against? How could one forgotten `where organization_id` leak data, and what in the design makes that harder? Why is the key prefix safe to show? What does SameSite protect against, and what doesn't it?

---

### M4: Synchronous notification MVP + dashboard v1
**Learn first:** 1) use-case (application service) design; 2) Strategy, Adapter and Factory patterns; 3) Open/Closed and Dependency Inversion in practice; 4) why logic-less templates; 5) keyset vs offset pagination; 6) idempotency basics.

**Build**
1. End users: CRUD plus upsert by `external_id`.
2. Templates: CRUD, immutable versions, logic-less escaping renderer, preview endpoint.
3. `NotificationProvider` **port**: `send(message)` returns a result that distinguishes retryable from non-retryable failures. Adapters: SMTP (Mailpit), mock SMS, mock push. A factory selects by channel and tenant config (credentials decrypted only in the adapter).
4. Use case `SendNotification`: resolve user, create the notification and one delivery per channel (`PENDING`), render, send synchronously (`PROCESSING` → `SENT` / `FAILED`), record `delivery_attempts`. **Mark it clearly as the MVP that M5 replaces.**
5. Basic `Idempotency-Key`: stored with the notification, enforced by the Postgres unique constraint; a repeat returns the existing notification. (Redis fast path and the concurrency and crash proofs come in M7.)
6. `POST /v1/notifications`, `GET /v1/notifications` and `/:id` with keyset pagination and filters; OpenAPI spec generated from `contracts`.
7. Dashboard v1: end users, templates with preview, notifications table, detail page with per-delivery status timeline (from `delivery_events`).

**Prove it:** send with curl and see the email in Mailpit; add a second fake provider **without editing** `SendNotification`; send the same `Idempotency-Key` twice and count notifications (1); fire 200 requests in a loop and **measure** latency (this sets up "why Kafka").

**Done when:** a curl with an API key sends a real email visible in Mailpit; the dashboard shows it with its timeline; the OpenAPI page lists the endpoints.

**Teach-back:** Which SOLID principle does the provider port satisfy, and how would you add Provider B? Why is a logic-less template engine safer? What breaks about this design under load? Why keyset pagination? Why is a notification separate from its deliveries?

---

### M5: Async with Kafka + transactional outbox
**Learn first:** 1) why async at all; 2) topics, partitions, keys, consumer groups, offsets; 3) delivery semantics: at-most, at-least, exactly once (and why "exactly-once delivery" to an external system is not possible); 4) the dual-write problem; 5) the transactional outbox (polling vs CDC such as Debezium); 6) idempotent consumers; 7) consumer lag.

**Build**
1. Event envelope and zod schemas in `packages/contracts`; Kafka producer and consumer **ports** and adapters. Add Kafka topics to `docs/ARCHITECTURE.md`.
2. `outbox_events` table. `SendNotification` now creates the notification and inserts an outbox row in **one transaction** (through the Unit of Work), then returns `202`. Remove the sync-only `PENDING → PROCESSING` transition.
3. **Outbox relay** in the worker: poll unpublished rows with `FOR UPDATE SKIP LOCKED` in batches, publish to `notification.requested`, mark published. Several relays must not double-publish concurrently; duplicates after a crash are acceptable. Clean up published rows after a retention period.
4. First consumer: consume, create deliveries as `PENDING` (idempotent through `unique (notification_id, channel)`), move them to `QUEUED` in the same transaction, then to `PROCESSING` when the consumer picks them up, send through the provider port, move to `SENT` or `FAILED`. Commit the offset **after** the DB state is written.
5. **Idempotent consumer:** reprocessing the same event must not create duplicate records or resend a delivery already marked `SENT`.
6. Propagate `traceId` through Kafka headers.

**Prove it:**
- Kill the worker mid-processing and restart. Expect no lost notification and no duplicate records. Identify the one window (provider accepted, DB not yet updated) where a duplicate email is possible, reproduce it once on purpose, and explain how provider idempotency keys would close it.
- Kill the API right after the DB commit. Delivery should still happen.
- Inspect partitions, offsets and lag in Kafka UI.
- Compare API p95 latency with M4 (measured).

**Done when:** the crash scenarios behave as described; p95 latency is lower than M4 and measured.

**Teach-back:** What is the dual-write problem, and how does the outbox fix it? Why at-least-once and not exactly-once? Where exactly can a duplicate email still happen? What happens to ordering if you change the partition key? What does consumer lag tell you? What breaks if the offset is committed before the DB write?

---

### M6: Reliability and channel workers
**Learn first:** 1) retryable vs non-retryable errors; 2) exponential backoff and why jitter; 3) retry topics, since Kafka has no per-message delay; 4) dead-letter queues and replay; 5) circuit breaker states; 6) failover and bulkheads.

**Build**
1. A routing step consumes `notification.requested`, creates deliveries and fans them into channel topics; separate consumer groups for `email`, `sms`, `push`. Claude Code explains how routing publishes safely (worker-side outbox vs idempotent re-run on replay) and Vijay picks.
2. Error taxonomy: retryable (timeout, 5xx, 429) vs non-retryable (invalid recipient, other 4xx). Never retry the second kind.
3. Retry with backoff and jitter using tiered retry topics (`RETRY_WAITING`). Claude Code explains how the tiers work and the trade-off against a DB or Redis delay. Configurable max attempts. Record every attempt.
4. DLQ topic, `DEAD_LETTER` state, dashboard view and a **manual replay** action.
5. Circuit breaker (closed, open, half-open) per provider behind an interface, own implementation with unit tests. Explain what in-memory state means with several workers.
6. Failover: primary to fallback by `provider_configs` priority and breaker state.
7. A configurable `FlakyProvider` for demos and tests.
8. **Required failure tests:** provider timeout, provider 500, provider 400, duplicate event, worker crash mid-send, Kafka briefly unavailable, DB transaction failure.

**Prove it:** scripted demo: primary fails, retries with backoff, breaker opens, fallback delivers; a poison message reaches the DLQ and is replayed.

**Done when:** the demo runs end to end and all failure tests pass.

**Teach-back:** Why is retrying a 400 a bug? Why add jitter? What does half-open do? Why can retry topics reorder messages, and does it matter here? What happens when breaker state lives in memory and you run three workers?

---

### ★ Resume checkpoint (after M6, about 3 days)
The strongest part of the project exists now. Make it presentable in case life gets in the way later:
1. README: what it is, a quickstart, one curl example, and an architecture diagram.
2. A 2 to 3 minute recorded demo (video or GIF): send → retry → breaker opens → failover → DLQ replay.
3. One short write-up in your own words: "the dual-write problem and how NotifyX solves it", with your measured M4 vs M5 latency.
4. Check git history for secrets before the repo goes public.

---

### M7: Gateway hardening with Redis
**Learn first:** 1) fixed window vs sliding window vs token bucket; 2) why rate-limit checks must be atomic (Lua); 3) cache-aside, TTL, invalidation and cache stampede; 4) idempotency semantics (what a replay returns, what a mismatched body returns); 5) fail-open vs fail-closed.

**Build**
1. Token-bucket rate limiter in Redis Lua: per tenant (by plan) and per API key; headers and `429 Retry-After`. Decide fail-open vs fail-closed when Redis is down, and write the reason in your journal.
2. Cache-aside for templates and provider configs; invalidate on update; TTL jitter; protect against stampede. Measure hit rate.
3. Full `Idempotency-Key`: Postgres unique `(organization_id, idempotency_key)` stays the truth, Redis is the fast path, a replay returns the **original** response, and a different body with the same key returns 422 (request fingerprint). Test the crash case: *DB committed, API died before responding, client retries.*
4. Centralize validation and problem+json errors in the gateway.
5. Dashboard: usage meter, API key last-used.

**Prove it:** fire 2,000 requests and read the 429s and headers; send 50 concurrent requests with the same key and count notifications created (must be 1); stop Redis and confirm behaviour matches your decision; remove cache invalidation and see stale data.

**Done when:** all four proofs behave as described and are scripted.

**Teach-back:** Why keep the unique constraint if Redis already checks? What is a fixed window's burst problem? What happens if cache invalidation is skipped? When is fail-open right, and when is it dangerous?

---

### M8: Preferences, routing, scheduling, digests
**Learn first:** 1) rule engines and Chain of Responsibility; 2) time zones and quiet hours; 3) scheduling at scale (why polling every second is bad); 4) claiming work safely with `SKIP LOCKED`; 5) aggregation windows.

**Build**
1. Preferences: categories by channels per end user, API and dashboard page, cached (M7 cache-aside).
2. Routing chain (inside the M6 routing step): preference check, quiet hours in the user's time zone, channel priority, critical override. Each rule separately unit-tested; each skip moves the delivery to `SUPPRESSED` with a reason (for example `SUPPRESSED_BY_PREFERENCE`).
3. Scheduling (`sendAt`): deliveries start `SCHEDULED`; a DB-backed scheduler with an indexed `scheduled_at` claims batches with `SKIP LOCKED`, safe after a crash; cancel endpoint (`CANCELED`). Explain and mitigate the "everyone at 10:00:00" burst (batching, smoothing, per-tenant fairness).
4. Digests: collect events per tenant, user and digest key in a window and emit one summary. Compare Redis and Postgres storage, then choose; handle window close, restarts and duplicates.
5. Dashboard: scheduled list, a "why was this not sent?" view.

**Prove it:** run two scheduler instances and confirm each scheduled notification is enqueued exactly once; send N events into a digest and count outputs (must be 1).

**Done when:** both proofs pass; suppression reasons are visible.

**Teach-back:** Why is "query every second" a poor scheduler, and when is it fine? How do you prevent duplicate scheduled execution? Where do time zones cause bugs? What does a digest do if the worker restarts mid-window?

---

### M9: Real-time (SSE + WebSocket) and in-app inbox
**Learn first:** 1) SSE vs WebSocket trade-offs; 2) pub/sub fan-out and what it does not guarantee; 3) authenticating long-lived connections (and why `EventSource` can't send custom headers); 4) reconnection and replay (`Last-Event-ID`); 5) backpressure.

**Build**
1. Workers publish status events to Redis pub/sub (`notif:{organizationId}:events`).
2. **SSE** `GET /console/notifications/stream` for the dashboard: session-cookie auth, heartbeats, `Last-Event-ID` resume by replaying missed rows from `delivery_events` in Postgres.
3. **WebSocket** for the in-app bell: end-user auth with a **NotifyX-issued subscriber token**: the customer's backend calls `POST /v1/subscriber-tokens` with its API key, NotifyX returns a short-lived token signed with a single server-side secret and scoped to `organizationId:endUserId`, and the WebSocket gateway verifies it (the customer manages no signing secret); rooms per `organizationId:endUserId`; mark-as-read from the client (the reason WebSocket fits here).
4. `inbox_messages` table, inbox REST endpoints, unread counts.
5. Run **two API instances** and confirm an event reaches clients on either.
6. Dashboard: live status timeline; a tiny demo page that simulates a customer's app with the bell.

**Prove it:** send a notification and watch the dashboard update live and the bell pop in a second browser; drop the connection and watch missed events replay; try to subscribe to another tenant's room (must be refused).

**Done when:** all three proofs pass across two API instances.

**Teach-back:** Why SSE for status and WebSocket for the bell? What does Redis pub/sub not guarantee, and how does the replay design make up for it? How do you stop a user joining another tenant's room?

---

### M10: Data scale: indexing, partitioning, analytics
**Learn first:** 1) reading `EXPLAIN (ANALYZE, BUFFERS)`; 2) when an index is used and when it isn't; 3) declarative range partitioning and partition pruning; 4) why unique keys on partitioned tables must include the partition key; 5) retention and detaching old partitions; 6) rollup tables; 7) partitioning vs sharding (and how you would shard NotifyX, explained, not built).

**Build**
1. Seed millions of `notifications`, `deliveries`, `delivery_events` and `delivery_attempts`.
2. Capture `EXPLAIN (ANALYZE, BUFFERS)` for the main list, filter and analytics queries; fix with indexes; keep before and after in your journal.
3. Partition the high-volume tables by **monthly range on `created_at`**, keeping `organization_id`-led indexes. Explain and resolve how the idempotency unique constraint works under the partition-key rule; the same rule applies to `unique (notification_id, channel)` on `deliveries`, which must also include the partition key. Automate creating future partitions; define retention. **Verify what Prisma can and cannot do here and use raw SQL migrations where needed.**
4. Analytics: hourly and daily rollup table maintained by a worker; dashboard charts (volume, delivery rate, latency percentiles).
5. Write a one-page sharding design for NotifyX in `docs/ARCHITECTURE.md`: shard key choice, the hot-tenant problem, cross-shard queries. No second database.
6. **Stretch:** Postgres Row-Level Security as defense in depth.

**Prove it:** before and after query plans showing partition pruning; analytics page speed on the large dataset.

**Done when:** your plans show pruning working; you can explain partitioning vs sharding using your own system as the example.

**Teach-back:** What is partition pruning and when does it fail? Why monthly range partitions for this data? What is a hot shard, and how would your shard key avoid one? What does partitioning not fix?

---

### M11: Observability, load testing, wrap-up
**Learn first:** 1) the three pillars: logs, metrics, traces; 2) percentiles vs averages; 3) load-test design (scenario, target, measure); 4) graceful shutdown; 5) what changes at 10x and 100x.

**Build**
1. Metrics (Prometheus format): HTTP rate and latency, deliveries by status, Kafka consumer lag, provider errors, breaker state, Redis hit rate, outbox backlog, DLQ size. One Grafana dashboard provisioned as code.
2. **OpenTelemetry tracing** across API, outbox, Kafka, worker, provider: one trace shows a notification's whole journey.
3. **k6 load tests:** define scenario and target first, then measure: sync vs async, effect of cache, effect of partitioning, behaviour at the rate limit. Report only measured numbers, with machine and method.
4. Graceful shutdown (drain consumers, finish in-flight work), timeouts everywhere.
5. README with quickstart and API examples; a short "what changes at 10x and 100x" section in `docs/ARCHITECTURE.md`.
6. Scripted demos: normal delivery; provider failure and failover; duplicate request; tenant isolation; worker crash; live dashboard.
7. Two more short write-ups from Appendix B in your own words (for example idempotency under concurrency, partition-key choice).

**Done when:** you can clone fresh, run one command, follow the README and reproduce every demo; every number you quote was measured.

---

### M12 (stretch): Outbound customer webhooks
Customers register an endpoint and receive delivery status events. Teaches HMAC request signing, retries to someone else's server (reusing the M6 retry design), timeouts, and SSRF protection (block private and internal addresses).

### M13 (stretch): MCP server
Only after M1 to M11. A thin MCP adapter over the **same use cases** (no duplicated business logic) exposing read-only tools first (for example `get_notification_analytics`, `list_failed_deliveries`, `get_delivery_status`, `get_provider_health`), with scoped authentication.

---

## 10. Claude Code setup and environment notes

**Setup is just:** `CLAUDE.md` (Section 9, M0), minimal permission settings, the two docs locations. No skills, no subagents, no hooks. If a real annoyance appears later, fix it then.

**Environment notes from earlier attempts on this machine (Windows host; verify, versions change):**
- On Windows, `localhost` can resolve to IPv6 `::1` while Docker publishes on IPv4. For Kafka, advertise the host listener as `127.0.0.1` and use `127.0.0.1` in env URLs. Always repeat a connection test several times; a single pass proves little.
- Kafka needs separate listeners for container-to-container and host-to-container access, plus a controller listener in KRaft.
- Recent pnpm blocks dependency build scripts by default; if a native-addon package needs one, allow **only that package** and note why.
- Ports may clash with a local Postgres on 5432; map the container to another host port (for example 5433) and keep it consistent in `.env.example`.
- Newer Postgres images may expect a different data-volume path than older ones; check the image docs before mounting.
- PowerShell 5.1 mangles double quotes in command-line prompts; use Git Bash, PowerShell 7 or a file.
- Kafka, Postgres, Redis and Testcontainers together need a fair amount of memory; check the Docker Desktop memory limit if containers get killed.

---

## 11. Prompt templates

**First prompt (M0)**
> Read `NOTIFYX_BUILD_PLAN.md` fully. Do M0 only. Propose a short `CLAUDE.md` (under 80 lines) using the hard rules in the plan, minimal permission settings (deny `.env*` reads, ask before push or destructive git), and the `docs/` skeleton. Show me each file before creating it. Do not create skills, subagents, hooks or decision-record files. Stop when M0's "Done when" is met.

**Start a milestone (plan mode)**
> Read Sections 1 to 7 of `NOTIFYX_BUILD_PLAN.md` and milestone M{n}. Enter plan mode. Give me the design options with trade-offs, your recommendation, and a numbered step list with a test for each step. Do not write code yet. Flag anything in the plan you think is wrong or ambiguous.

**See a concept in this code**
> I just read about {concept}. Show me where and how it appears in this codebase, and ask me one question to check I understood.

**Build a step**
> Implement step {k} of M{n} only. First read the existing code. Verify any library API against current docs and tell me the version. Explain your design before writing code. Write code and tests following Section 7.1, self-review the diff, run typecheck, lint and tests, show real output, and update `docs/ARCHITECTURE.md` if needed. Then walk me through it (Section 3.1, rule 4).

**Break it on purpose**
> Give me a failure experiment for this step (kill Redis, kill the worker, slow the provider, duplicate a message). Ask me to predict the outcome first. Then run it and compare.

**Explain it like an interview**
> Explain this module as if I must defend it in a system design interview: the problem, the alternatives rejected, failure modes, how it scales, and what changes at 100x load.

**Teach-back**
> Ask me the teach-back questions for M{n} one at a time. Wait for my answer, then grade it, correct gaps and add one harder follow-up.

---

## 12. Definition of Done (every milestone)

- [ ] Typecheck, lint, unit and integration tests pass locally and in CI
- [ ] The "Done when" demo has been run for real, by Vijay
- [ ] New tables, topics, Redis keys and endpoints are in `docs/ARCHITECTURE.md`
- [ ] No secrets in repo or logs; tenant isolation tests still pass
- [ ] Teach-back answered; journal entry written; milestone tagged
- [ ] The project still starts with one command

---

## Appendix A: Patterns and principles map

| Pattern or principle | Where | Milestone |
|---|---|---|
| Hexagonal (ports and adapters), DIP | `core` ports, infrastructure adapters | M2+ |
| Repository, Unit of Work | Prisma repositories and transactions behind ports | M2 |
| State machine | Delivery lifecycle | M2 |
| Strategy, Adapter, Factory | Providers and channel selection | M4 |
| Transactional outbox | Reliable publishing | M5 |
| Idempotent receiver | API and consumers | M4, M5, M7 |
| Competing consumers | Channel workers | M5, M6 |
| Retry, backoff, jitter, DLQ | Failure handling | M6 |
| Circuit breaker, bulkhead | Providers | M6 |
| Cache-aside | Templates, provider configs, preferences | M7, M8 |
| Token bucket | Rate limiter | M7 |
| Chain of Responsibility | Routing and policy engine | M8 |
| Pub/Sub, Observer | Status events to real-time | M9 |
| Partitioning (sharding explained) | Data layer | M10 |

## Appendix B: Interview stories this project gives you

The dual-write problem and the outbox; at-least-once vs exactly-once (and where a duplicate send can still happen); idempotency under concurrency; partition-key choice and hot partitions; retries, circuit breakers and failover; cache invalidation; fail-open vs fail-closed; SSE vs WebSocket; partitioning vs sharding; tenant isolation.
