# Hookbox

A personal, permanent webhook listener, inspector, and replayer built on **Cloudflare Workers + D1 + Durable Objects**, with a **localhost CLI relay** and optional **Cloudflare Quick Tunnel** browser URL support.

## Features
- **Permanent Webhook URLs:** Create named or random endpoints (`/h/<slug>` and `/h/<slug>/*`) with custom HTTP response status, headers, body, and simulated delay.
- **Exact Raw Payload Capture:** Stores raw request bytes (base64) alongside headers, query params, and metadata so HMAC signatures (Stripe, GitHub, Twilio, etc.) remain valid on replay.
- **Real-Time Dashboard:** Live WebSocket event stream, JSON formatting, search/method filtering, and replay history.
- **Two Ways to Replay:**
  1. **Direct / Browser Tunnel URL:** Replay directly from the Cloudflare Worker to any staging URL or `https://*.trycloudflare.com` quick tunnel URL.
  2. **Localhost CLI Relay:** Connect your laptop to the Worker over an outbound WebSocket to auto-forward live webhooks or trigger on-demand replays straight to `http://localhost:PORT` without opening inbound ports.

## Local Development

Requires **Node 22.19 or newer**, the minimum for Wrangler 4.

1. Install dependencies:
   ```bash
   npm install
   ```
2. Copy `.dev.vars.example` to `.dev.vars` (or leave `ADMIN_TOKEN` unset for no-auth local dev):
   ```bash
   cp .dev.vars.example .dev.vars
   ```
3. Apply the D1 migration locally:
   ```bash
   npm run db:migrate:local
   ```
4. Start the local Worker:
   ```bash
   npm run dev
   ```
   Open `http://127.0.0.1:8787` in your browser, create an endpoint (e.g. `stripe-test`), and send a test webhook:
   ```bash
   curl -X POST http://127.0.0.1:8787/h/stripe-test \
     -H "Content-Type: application/json" \
     -d '{"event":"invoice.paid","amount":4200}'
   ```

## Localhost CLI Relay & Browser Tunnel

Forward incoming webhooks and UI-triggered replays to a local server:

```bash
HOOKBOX_TOKEN=YOUR_ADMIN_TOKEN npm run relay -- \
  --url https://hookbox.<your-subdomain>.workers.dev \
  --slug stripe-test \
  --target http://localhost:3000 \
  --tunnel
```

The token is sent as an `Authorization` header, never in the URL. Pass it through `HOOKBOX_TOKEN` rather than `--token`, because command-line flags are visible to other users through `ps`.

**Replay targets are restricted.** A dashboard replay sent through the relay may only go to the `--target` origin or the tunnel URL's origin. Anything else is refused and recorded as a failed replay, so a leaked dashboard token can't turn the relay into a way into your LAN. To allow more, pass `--allow-origin http://localhost:4000,http://127.0.0.1:3000`.

- `--tunnel` spawns `cloudflared tunnel --url http://localhost:3000` (install via `brew install cloudflared`), prints the `https://*.trycloudflare.com` URL, and syncs it to the Hookbox UI automatically.
- Add `--no-forward` if you only want manual replays from the dashboard instead of automatic live forwarding.
- If several relays are connected to one endpoint, only the **most recently connected** relay with auto-forward on forwards live events, so localhost never gets duplicates. The others just log what arrives.

## Limits

- **Body size:** bodies over `MAX_BODY_BYTES` (default 512 KB, set in `wrangler.jsonc`) are stored truncated and flagged. The sender still gets the endpoint's configured response. A truncated event can't be replayed or auto-forwarded with its raw body, but you can replay it with an edited payload.
- **Storage failures** never turn into a `500` for the sender: the endpoint's configured response is still returned, with `x-hookbox-stored: false` in place of `x-hookbox-event-id`.
- **Retention:** each endpoint keeps the newest `MAX_EVENTS_PER_ENDPOINT` events (default 500).

## Testing

```bash
npm test
```

The tests run inside workerd, the real Workers runtime, through `@cloudflare/vitest-plugin`, using local D1 and Durable Objects. They need no Cloudflare account and never touch your deployed data. `vitest.config.ts` sets a test `ADMIN_TOKEN` and a 1 KB `MAX_BODY_BYTES`, and `test/setup.ts` applies the migrations.

- `test/integration/auth.test.ts`: Bearer tokens, signed session cookies (tampering, forged expiry, token rotation), and failing closed without `ADMIN_TOKEN`.
- `test/integration/ingest.test.ts`: configured responses, exact raw bytes, truncation, retention, and answering the sender when storage fails.
- `test/integration/replay.test.ts`: server replay keeps the bytes and signatures, drops Cloudflare headers, records errors, and refuses raw replay of truncated events. Outbound `fetch` is stubbed.
- `test/integration/hub.test.ts`: live dashboard push, single-relay forwarding and failover, forward results, relay replay round trips, and the keep-alive auto-response.

The CLI relay's tests run on Node in a separate vitest project. Its logic lives in `cli/lib.ts`, and `cli/relay.ts` only connects that logic to the process, the WebSocket and `cloudflared`.

- `test/cli/lib.test.ts`: argument parsing, allowed replay origins (including LAN targets, other ports, non-http schemes and redirects), the startup token and slug check, and auto-forward and replay sent to a real local HTTP server.
- `test/cli/relay-process.test.ts`: runs the real CLI as a child process and checks its exit codes and messages for `--help`, bad arguments, a wrong token and an unknown slug.

Run one side with `npx vitest run --project worker` or `--project cli`.

`npm run typecheck` checks the two sides separately. `tsconfig.json` covers the Worker with Workers types only, and `tsconfig.cli.json` covers the CLI with Node types only. The CLI may import only the runtime-neutral `src/types.ts` and `src/forwarding.ts`.

**CI:** `.github/workflows/ci.yml` runs typecheck, tests and a `wrangler deploy --dry-run` build on Node 22 and 24, for every push to `main` and every pull request. It needs no Cloudflare account or secrets.

## Deploy to Cloudflare Workers (Permanent URL)

1. Log in to Cloudflare:
   ```bash
   npx wrangler login
   ```
2. Create the D1 database and paste the returned `database_id` into `wrangler.jsonc`:
   ```bash
   npx wrangler d1 create hookbox-db
   ```
3. Apply migrations to the remote D1 database:
   ```bash
   npm run db:migrate:remote
   ```
4. Set your dashboard/CLI admin token (**required**: without it, the deployed dashboard, API and WebSockets return `503` and refuse access; only `localhost` runs without a token):
   ```bash
   npx wrangler secret put ADMIN_TOKEN
   ```
5. Deploy:
   ```bash
   npm run deploy
   ```
   Your permanent webhook URLs will be live at `https://hookbox.<your-subdomain>.workers.dev/h/<slug>` (or bind a custom domain in Cloudflare Dashboard -> Workers & Pages -> Triggers).
