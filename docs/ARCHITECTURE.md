# NotifyX Architecture Reference

Living reference. Updated in the same change that adds or alters anything listed here.
Design and reasoning live in NOTIFYX_BUILD_PLAN.md; this file records what actually exists.

## Versions

Pinned exactly in `package.json` / `pnpm-lock.yaml`.

| Tool                   | Version | Note                                                                                      |
| ---------------------- | ------- | ----------------------------------------------------------------------------------------- |
| Node.js                | 26.13.1 | Active LTS; `engines` requires >= 26                                                      |
| pnpm                   | 12.23.0 | Pinned via `packageManager`                                                               |
| TypeScript             | 6.0.3   | **Exception:** 7.0.2 is latest, but typescript-eslint 8.74.0 supports `typescript <6.1.0` |
| ESLint                 | 10.15.0 | Flat config, `defineConfig` from `eslint/config`                                          |
| @eslint/js             | 10.0.1  |                                                                                           |
| typescript-eslint      | 8.74.0  | `strictTypeChecked` + `stylisticTypeChecked`, `projectService`                            |
| eslint-config-prettier | 10.1.8  | Turns off ESLint rules that conflict with Prettier                                        |
| Prettier               | 3.10.1  |                                                                                           |
| globals                | 17.14.0 |                                                                                           |
| @types/node            | 26.6.11 | Matches Node major                                                                        |

### Docker images (`infra/docker/docker-compose.yml`)

| Image           | Tag     | Note                                                                                                         |
| --------------- | ------- | ------------------------------------------------------------------------------------------------------------ |
| postgres        | 18.7    | **Exception:** 19.0 is latest; Prisma docs read so far don't mention 19 (RC docs: minimum 15); revisit in M2 |
| redis           | 8.12.0  |                                                                                                              |
| apache/kafka    | 4.2.2   | **Exception:** 4.4.0 is latest; @platformatic/kafka 2.20.0 supports Kafka 3.5.0–4.2.0                        |
| kafbat/kafka-ui | v1.5.1  | Maintained fork; provectuslabs/kafka-ui unmaintained since 2024-04                                           |
| axllent/mailpit | v1.34.0 |                                                                                                              |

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

Named volumes: `postgres-data`, `redis-data`, `kafka-data` (prefixed `notifyx_` by compose).

## Environment variables

| Name                | Used by            | Default       | Notes                                     |
| ------------------- | ------------------ | ------------- | ----------------------------------------- |
| `POSTGRES_USER`     | compose (postgres) | `notifyx`     | Dev-only default                          |
| `POSTGRES_PASSWORD` | compose (postgres) | `notifyx_dev` | Dev-only default; port bound to 127.0.0.1 |
| `POSTGRES_DB`       | compose (postgres) | `notifyx`     |                                           |

## Tables

_None yet (M2)._

## Kafka topics

_None yet (M5)._

## Redis keys

_None yet (M7)._

## Endpoints

_None yet (M1)._
