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

## Environment variables

_None yet (M1)._

## Tables

_None yet (M2)._

## Kafka topics

_None yet (M5)._

## Redis keys

_None yet (M7)._

## Endpoints

_None yet (M1)._
