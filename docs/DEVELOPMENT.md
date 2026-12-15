# Developing Hookbox

For working on Hookbox itself. To use it, see the [README](../README.md).

## Run it locally

Needs Node.js 22.19 or later.

```bash
npm install
cp .dev.vars.example .dev.vars   # ADMIN_TOKEN empty: localhost needs no sign-in. Any value works locally.
npm run db:migrate:local
npm run dev                      # http://127.0.0.1:8787
```

Create an endpoint with the slug `stripe-test`, then send it something:

```bash
curl -X POST http://127.0.0.1:8787/h/stripe-test \
  -H "Content-Type: application/json" -d '{"event":"invoice.paid","amount":4200}'
```

Run the CLI from source with `npm run relay -- --url http://127.0.0.1:8787 --slug stripe-test` or `npm run relay -- replay <event-id> …`. Keep the `--`: without it, npm keeps the flags for itself.

## Project layout

| Path | What's there |
| --- | --- |
| `src/index.ts` | The Worker: webhook ingest, the API, auth, the daily retention job. |
| `src/hub.ts` | The Durable Object that pushes live events to dashboards and relays over WebSockets. |
| `src/ui.ts` | The dashboard: one HTML page with inline CSS and JavaScript. |
| `src/signatures.ts`, `src/export.ts` | Browser JavaScript for the Signature tab and Export, kept as strings and inlined into the page. |
| `src/db.ts`, `migrations/` | D1 queries and schema. |
| `src/forwarding.ts`, `src/curl.ts`, `src/types.ts` | Code shared by the Worker and the CLI. It must not use Worker-only or Node-only APIs. |
| `src/limits.ts` | Defaults for the free-plan limits. |
| `cli/lib.ts` | The CLI's logic, unit-tested. |
| `cli/commands.ts` | The `relay` and `replay` commands: process, WebSocket and `cloudflared` wiring. |
| `cli/relay.ts`, `cli/hookbox.ts` | Entry points: `npm run relay` in a clone, and the `hookbox-cli` npm package. |
| `scripts/` | `build-cli.ts` (bundles the npm package), `cpu-check.ts`, `release-notes.ts`. |

**Ground rules:** everything must fit Cloudflare's free plan, so think about requests, CPU, D1 writes and Durable Object wake-ups with every change. Replays must keep a webhook's exact bytes. Nothing may weaken auth: a deployed Worker refuses requests when `ADMIN_TOKEN` is missing, a placeholder or shorter than 24 characters.

**Deploy to Cloudflare button:** it copies the repo into the user's account, provisions resources from `wrangler.jsonc`, asks for the secrets listed in `.dev.vars.example` (so `ADMIN_TOKEN` stays empty there) and runs `npm run deploy`. Descriptions on its setup page come from `cloudflare.bindings` in `package.json`, and a repo test makes sure every binding, var and secret has one. Migrations run by binding name (`DB`), because users may rename the database. The shared-config checks in `test/repo/` only run in this repo, since a user's copy gets its own `database_id`.

## Checks

```bash
npm run typecheck   # Worker and CLI checked separately
npm test            # all tests; no Cloudflare account needed
```

- **Worker tests** (`test/integration/`) run inside workerd, the real Workers runtime, with local D1 and Durable Objects, through `@cloudflare/vitest-plugin`. They cover auth and sessions, ingest and truncation, replay, the live hub and relay failover, routing, storage limits and retention. `vitest.config.ts` sets a test token and a 1 KB body limit.
- **CLI tests** (`test/cli/`) run on Node. They cover argument parsing, the replay allowlist, forwarding to a real local server, and the CLI run as a process. They also pack the npm package, install the tarball and run the installed `hookbox` command. The Signature and Export tests run the exact browser code the dashboard inlines. The cURL tests paste generated commands into a real shell.
- **Repo tests** (`test/repo/`) keep the repo deployable by anyone: no account IDs in `wrangler.jsonc`, secrets git-ignored, a CHANGELOG entry for the current version, and a `compatibility_date` no more than 180 days old.

Run one side with `npx vitest run --project worker` or `--project cli`.

`tsconfig.json` covers the Worker with Workers types, and `tsconfig.cli.json` covers the CLI and scripts with Node types.

## Checking the free-plan CPU limit

Free Workers get 10 ms of CPU per request, and big bodies cost more. `wrangler dev` doesn't enforce the limit, so measure on your deployment:

```bash
npx wrangler login
HOOKBOX_TOKEN=<token> npm run cpu-check -- --url https://hookbox.<you>.workers.dev --repeats 10
```

The script creates a temporary endpoint and starts `wrangler tail`. It sends payloads from 1 KB to 512 KB, prints each size's median and max CPU time, and deletes the endpoint. With `--repeats 10` it uses about 55 requests. It recommends a `MAX_BODY_BYTES` if a size fails or its median goes over 10 ms. Options: `--sizes 1,32,64`, `--repeats <n>`, `--worker <name>`, and `--no-tail` to only check that each request was answered.

## CI and dependencies

- **CI** (`.github/workflows/ci.yml`) runs the typecheck, the tests and a `wrangler deploy --dry-run` build on Node 22 and 24, for every push to `main` and every pull request.
- **Dependabot** opens grouped update PRs every Monday, and a PR that passes CI is safe to merge. `@types/node` major updates are skipped, because the types must match the oldest supported Node (22).
- **`compatibility_date`** isn't updated by Dependabot. When the repo test reports it as stale, set it to a recent date in `wrangler.jsonc` and run the tests.

## Releasing

1. Move the CHANGELOG's "Unreleased" entries under a new `## [x.y.z] - YYYY-MM-DD` heading.
2. `npm version x.y.z --no-git-tag-version`, then commit.
3. Tag and push:
   ```bash
   git tag -a vx.y.z -m "vx.y.z"
   git push origin vx.y.z
   ```

`.github/workflows/release.yml` checks the tag matches `package.json` and runs the same checks as CI. It then creates the GitHub release, using that version's CHANGELOG section as the notes. Finally it publishes `hookbox-cli` to npm through trusted publishing, with provenance and no stored npm token. If npm already has that version, it skips the publish. npm may hold a new version for approval on npmjs.com before it goes public.

`npm run build:cli` builds the npm package into `dist-cli/`: one bundled file with no dependencies. It takes the package version from the root `package.json`, so the two always match. The root package is `"private": true`, so `npm publish` at the root fails instead of publishing the Worker.
