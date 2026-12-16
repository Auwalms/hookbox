# Changelog

All notable changes to Hookbox. Versions follow [Semantic Versioning](https://semver.org/); before 1.0, a minor version may include breaking changes, and they are listed under **Breaking**.

When you update a self-hosted instance, read every entry since your version. Migrations are applied by `npm run deploy`.

## Unreleased

### Breaking

- **A deployed Hookbox now refuses to run with a weak `ADMIN_TOKEN`**: shorter than 24 characters, or a placeholder such as `dev-secret-change-me`. It answers `503` with instructions, the same as when no token is set. Before updating, check your token's length. If it's short, set a new one with `openssl rand -base64 32` and `npx wrangler secret put ADMIN_TOKEN`. Local development (`localhost`) still accepts any token.

### Features

- **Deploy to Cloudflare button:** set up your own Hookbox in one click. Cloudflare copies the repo into your account, creates the database, asks for your admin token and deploys. Pushes to your copy redeploy automatically.
- Migrations now run by binding name, so a database with any name works.

## [0.3.0] - 2026-12-15

No migrations. Update with the README's **Updating** steps.

### Features

- **The relay is on npm** as [`hookbox-cli`](https://www.npmjs.com/package/hookbox-cli): `npx hookbox-cli relay ...` and `npx hookbox-cli replay <event-id> ...` work without a clone of this repo. It is a single file with no dependencies and needs Node.js 22.19 or later. The dashboard's **Copy CLI Relay Cmd** and **Copy replay command** buttons now copy the `npx` form. `npm run relay -- ...` still works in a clone.

### Other

- Releases also publish `hookbox-cli` to npm, with provenance.

## [0.2.1] - 2026-12-15

No migrations and no behaviour changes. Update with the README's **Updating** steps.

### Other

- Upgraded Hono 4 → 5 (the Worker bundle is about 10% smaller), vitest 4 → 5 and TypeScript 5 → 7. No behaviour changes. New routing tests pin down the subpath and auth-middleware matching that Hono 5's new wildcard rules could have affected.

## [0.2.0] - 2026-12-15

No migrations. Update with the README's **Updating** steps.

### Features

- **Signature tab** on each event: checks Stripe, GitHub, Shopify, Slack, Standard Webhooks / Svix, Paystack, Monnify or a generic HMAC signature against the stored raw body, in the browser. The secret never leaves the page. It warns when a signature's timestamp is too old for provider libraries to accept on replay.
- **Export** on each endpoint: downloads its events, with the current filters, as a JSON file for test fixtures. Each event has its exact body as base64, the full text and parsed JSON where possible, and its headers. Sender IP addresses are left out.
- **Copy as cURL** on each event: a `curl` command that resends the exact bytes and signature headers to the replay target.
- **`npm run relay -- replay <event-id>`** replays one stored event to your local server from the terminal. **Copy replay command** in the dashboard fills it in.

### Other

- Releases are created by GitHub Actions when a `v*` tag is pushed.

## [0.1.0] - 2026-12-15

First release.

### Features

- Webhook endpoints at `/h/<slug>` with random slugs and a configurable response (status, headers, body).
- Stores the exact raw request bytes, headers and a text preview of each event.
- Live dashboard over hibernatable WebSockets, with a ping auto-response so the Durable Object stays asleep when idle.
- Replay from the server, or through the relay to localhost, keeping the original body bytes so signatures still verify.
- Node CLI relay (`npm run relay`) with an optional `cloudflared` browser tunnel. One relay auto-forwards at a time, in the order events arrive, and another takes over when it disconnects.
- Admin token auth with a signed session cookie. The token is sent as an `Authorization` header and never in the URL. Without `ADMIN_TOKEN` the deployed Worker refuses requests (503) instead of running open.
- Relay replays are only sent to the relay's own `--target` origin.
- Free-plan limits: 128 KB bodies (larger ones are stored truncated and flagged), 200 events per endpoint, 7-day retention by a daily cron, and a storage gauge against D1's 500 MB.
- `npm run cpu-check` measures CPU time per payload size on your deployment and suggests a `MAX_BODY_BYTES`.
- Self-hosting guide, MIT license, integration tests in workerd, CLI tests and CI on Node 22 and 24.

[0.3.0]: https://github.com/Auwalms/hookbox/releases/tag/v0.3.0
[0.2.1]: https://github.com/Auwalms/hookbox/releases/tag/v0.2.1
[0.2.0]: https://github.com/Auwalms/hookbox/releases/tag/v0.2.0
[0.1.0]: https://github.com/Auwalms/hookbox/releases/tag/v0.1.0
