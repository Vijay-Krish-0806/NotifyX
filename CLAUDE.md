# NotifyX

Multi-tenant notification platform (a mini Novu / Courier) built as a **learning project**.
Modular monolith (NestJS API) + worker (NestJS standalone) + Next.js dashboard.
Postgres, Kafka (KRaft), Redis, Mailpit. pnpm workspaces, TypeScript strict.

**Source of truth: [NOTIFYX_BUILD_PLAN.md](NOTIFYX_BUILD_PLAN.md).** Read Sections 1–7 and the
current milestone before any change. If the plan conflicts with the code, a library's real
behaviour or the official docs, stop and say so.
Living reference (versions, tables, topics, Redis keys, endpoints, env vars): `docs/ARCHITECTURE.md`.

## Current milestone

**M4: Synchronous notification MVP + dashboard v1.** Update this line when a milestone closes. (M3 closed 2026-12-07, tag `m3`.)

## Working model

- Claude writes the code; Vijay learns from it and does not review line by line.
  Claude owns quality: self-review every diff against plan Section 7.1 before presenting it.
- One small, runnable step at a time. Before coding, explain the problem, the options, the
  choice and its trade-off; name the pattern being used.
- End every step with a walkthrough: files changed and their role, how a request or message
  flows through the new code, the key lines, what breaks in production without them, and one
  question to check understanding.
- When a real choice exists (for example a library), present the options; Vijay decides.
- Do not build ahead of the current milestone.
- Comments teach: say why a line exists and what breaks without it, in plain language, so each
  file reads as a lesson on its topic. Do not restate what the code already says.

## Hard rules

1. Postgres is the source of truth; Kafka and Redis are never the only record.
2. `packages/core` imports no framework, ORM, Kafka, Redis or HTTP library. Transactions go
   through the Unit of Work port.
3. Authentication, tenant resolution, rate limiting and idempotency live only in the gateway module.
4. `organization_id` always comes from the authenticated context, never from client input.
5. Delivery `status` changes only through the state machine, and every change writes a
   `delivery_events` row.
6. Never store raw API keys or plaintext provider credentials; never log secrets or tokens.
7. Every schema change is a migration. Every new table, topic, Redis key, endpoint or env var
   goes into `docs/ARCHITECTURE.md` in the same change.
8. Follow the code practices in plan Section 7.1.
9. Claude writes and self-reviews the code; end every step with a walkthrough.

## Truthfulness

- Verify every library API against the installed version and current official docs; state the version.
- After every step run typecheck, lint, tests and the relevant command; report real output.
- Never fabricate numbers. Say "I couldn't verify" instead of guessing.
- Say "at-least-once" or "exactly-once record" precisely; never claim exactly-once delivery.
- Never read `.env` files or print secrets.

## Commands

Run from the repo root (pnpm 12, Node 26; exact Node version in `.node-version`).

First time: `pnpm install` (its postinstall generates the Prisma client), `cp .env.example .env`
(local-only values; `.env` is git-ignored), `pnpm infra:up`, then `pnpm db:deploy`.

- `pnpm infra:up` / `pnpm infra:down`: start Docker services and wait until healthy / stop them
  (`pnpm infra:down -v` also wipes local data). Both read `.env`
- `pnpm dev`: builds the shared package and the Nest apps once, then runs everything in watch
  mode with `.env` loaded: package compiler, API (http://127.0.0.1:3000), worker, dashboard
  (http://127.0.0.1:3001). Edits to an app or to `packages/infrastructure` restart what uses them
- `pnpm lint`: ESLint (type-aware) over the whole repo
- `pnpm typecheck`: `typecheck` script in every workspace package
- `pnpm format` / `pnpm format:check`: Prettier write / verify
- `pnpm test`: every package's tests (fakes only; no Docker needed)
- `pnpm test:integration`: tests against a throwaway Postgres in Docker (Testcontainers); Docker
  must be running. Files are `*.integration-spec.ts`
- `pnpm db:migrate --name <change>`: after editing `prisma/schema.prisma`, generate the client and
  create + apply a migration. Add `--create-only` to hand-edit the SQL first (CHECKs). `pnpm db:deploy`
  applies pending migrations; `pnpm db:status` compares; `pnpm db:generate` regenerates the client; `pnpm db:seed` loads demo
  data (safe to rerun); `pnpm db:studio` browses the data in the browser (Prisma Studio)
- `pnpm build`: full build, dependency order; needs `NEXT_PUBLIC_API_URL` set (Next inlines it
  into the browser bundle at build time)
- One app only: `pnpm --env-file=.env --filter @notifyx/<api|worker|dashboard> dev` (build
  `@notifyx/infrastructure` first). Readable logs: append `| pnpm --filter @notifyx/api exec pino-pretty`
- CI (`.github/workflows/ci.yml`) runs format:check, lint, typecheck, test and build, and in a
  parallel job test:integration, on every push to main and every pull request

## Conventions

- Conventional commits (`feat:`, `fix:`, `test:`, `docs:`, `refactor:`, `chore:`), small, each leaving the project green.
- After each completed step: list the changed files in reading order, then ask Vijay; commit and
  push to `origin` only after a yes (Vijay reads the files before they are pushed).
- Windows host: use `127.0.0.1`, not `localhost`, for Docker-published services; use Git Bash
  or PowerShell 7 for commands with quotes.
