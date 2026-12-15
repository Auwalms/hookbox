# Hookbox

A personal, permanent webhook listener, inspector, and replayer built on **Cloudflare Workers + D1 + Durable Objects**, with a **localhost CLI relay** and optional **Cloudflare Quick Tunnel** browser URL support.

Hookbox is **self-hosted**: there's no shared service. You deploy your own instance to your own Cloudflare account, and it fits within the free plan. Each instance is single-user and locked behind your own admin token. See [Self-hosting](#self-hosting-on-cloudflare).

## Features
- **Permanent Webhook URLs:** Create named or random endpoints (`/h/<slug>` and `/h/<slug>/*`) with custom HTTP response status, headers, body, and simulated delay.
- **Exact Raw Payload Capture:** Stores raw request bytes (base64) alongside headers, query params, and metadata so HMAC signatures (Stripe, GitHub, Twilio, etc.) remain valid on replay.
- **Real-Time Dashboard:** Live WebSocket event stream, JSON formatting, search/method filtering, and replay history.
- **Two Ways to Replay:**
  1. **Direct / Browser Tunnel URL:** Replay directly from the Cloudflare Worker to any staging URL or `https://*.trycloudflare.com` quick tunnel URL.
  2. **Localhost CLI Relay:** Connect your laptop to the Worker over an outbound WebSocket to auto-forward live webhooks or trigger on-demand replays straight to `http://localhost:PORT` without opening inbound ports.

## Self-hosting on Cloudflare

You need a Cloudflare account (the free plan is enough), Node 22.19 or newer, and Git. A deploy creates three things in **your** account: a Worker called `hookbox`, a D1 database called `hookbox-db`, and a Durable Object for live updates. Nothing in this repo is tied to anyone else's account.

### First deploy

1. **Clone and install.**
   ```bash
   git clone https://github.com/Auwalms/hookbox.git
   cd hookbox
   npm ci
   ```
2. **Log in to Cloudflare.** This opens a browser to authorize Wrangler for your account.
   ```bash
   npx wrangler login
   ```
3. **Create the database.** If Wrangler asks whether to add the database to your config, answer **No**: `wrangler.jsonc` already has the binding, and Wrangler finds the database by name.
   ```bash
   npx wrangler d1 create hookbox-db
   ```
4. **Deploy.** This applies the database migrations (confirm with `y`), then deploys the Worker. It prints your URL, `https://hookbox.<your-subdomain>.workers.dev`.
   ```bash
   npm run deploy
   ```
   Wrangler may write your database's ID into `wrangler.jsonc`. It isn't needed.
   ```bash
   git restore wrangler.jsonc
   ```
5. **Set your admin token.** Until you do, the dashboard and API refuse all access with `503`. Generate a long random token and save it in your password manager:
   ```bash
   openssl rand -base64 32
   npx wrangler secret put ADMIN_TOKEN    # paste the token when prompted
   ```
   This takes effect immediately, with no redeploy.
6. **Check it.**
   ```bash
   curl -s -o /dev/null -w "%{http_code}\n" https://hookbox.<your-subdomain>.workers.dev/api/endpoints   # 401: locked
   ```
   Open the URL in a browser, sign in with the token, and create an endpoint. Its webhook URL is `https://hookbox.<your-subdomain>.workers.dev/h/<slug>`, shown with a copy button at the top of the endpoint's page and under its name in the sidebar.

   The URL uses the endpoint's **slug**, not its **name**. If you leave **Custom Slug** blank, Hookbox generates a random slug, so a name like "Stripe" does not give you `/h/stripe`. An unknown slug returns `404 Unknown webhook endpoint`. Random slugs are the safer choice (see [Keeping your instance private](#keeping-your-instance-private)).
7. **Optional: check the CPU limit.** Run `npm run cpu-check` as described in [Checking the free-plan CPU limit](#checking-the-free-plan-cpu-limit).

### Updating

```bash
git pull
npm ci
npm run deploy           # applies new migrations first, then deploys
git restore wrangler.jsonc
```

Your data, token and URL carry over. The migrations so far only add to the schema. Any future migration that changes existing data will say so in its release notes.

To stay on a tested version rather than the latest `main`, check out a release tag instead of pulling, for example `git checkout v0.1.0`. [CHANGELOG.md](CHANGELOG.md) lists what changed in each version. Read every entry since your version before updating.

### Keeping your instance private

Each instance has exactly one user: whoever holds its `ADMIN_TOKEN`.

- **Everything except webhook ingest requires the token.** That covers the dashboard data, API, WebSockets and relay. Without `ADMIN_TOKEN` set, a deployed instance refuses all access instead of running open. The page at `/` is just the sign-in screen and shows no data.
- **Webhook URLs are public by design,** because senders must be able to reach them. Anyone who knows a slug can post events to it, but can't read anything back. Leave the slug empty when creating an endpoint to get a random, unguessable one, and avoid guessable names like `stripe-test`.
- **Keep the token out of shell history and files.** Give it to the relay through `HOOKBOX_TOKEN`, not `--token`. Never put it in `wrangler.jsonc` or commit `.dev.vars`; both are covered by `.gitignore` and the repo's own tests.
- **Rotate the token** by running `npx wrangler secret put ADMIN_TOKEN` again with a new value. Every signed-in session is logged out immediately.
- **The free plan can't bill you.** If someone floods your webhook URLs, requests start failing once the free daily limits are reached; nothing is charged. The per-endpoint caps and the storage gauge (see [Limits](#limits)) keep the database from filling up.

### Removing it

```bash
npx wrangler delete hookbox        # the Worker
npx wrangler d1 delete hookbox-db  # the database and all captured events
```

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

Forward incoming webhooks and UI-triggered replays to a local server. The relay is published on npm as [`hookbox-cli`](https://www.npmjs.com/package/hookbox-cli), so you don't need a clone of this repo to run it, only Node.js 22.19 or later:

```bash
HOOKBOX_TOKEN=YOUR_ADMIN_TOKEN npx hookbox-cli relay \
  --url https://hookbox.<your-subdomain>.workers.dev \
  --slug stripe-test \
  --target http://localhost:3000 \
  --tunnel
```

The dashboard's **Copy CLI Relay Cmd** button fills this in. To skip `npx`, install it with `npm install -g hookbox-cli` and run `hookbox relay ...`. In a clone of this repo, `npm run relay -- ...` runs the same relay from source. Keep the `--` there, or npm keeps the flags for itself.

The token is sent as an `Authorization` header, never in the URL. Pass it through `HOOKBOX_TOKEN` rather than `--token`, because command-line flags are visible to other users through `ps`.

**Replay targets are restricted.** A dashboard replay sent through the relay may only go to the `--target` origin or the tunnel URL's origin. Anything else is refused and recorded as a failed replay, so a leaked dashboard token can't turn the relay into a way into your LAN. To allow more, pass `--allow-origin http://localhost:4000,http://127.0.0.1:3000`.

- `--tunnel` spawns `cloudflared tunnel --url http://localhost:3000` (install via `brew install cloudflared`), prints the `https://*.trycloudflare.com` URL, and syncs it to the Hookbox UI automatically.
- Add `--no-forward` if you only want manual replays from the dashboard instead of automatic live forwarding.
- If several relays are connected to one endpoint, only the **most recently connected** relay with auto-forward on forwards live events, so localhost never gets duplicates. The others just log what arrives.

### Exporting events

**Export** above the event list downloads that endpoint's events as `hookbox-<slug>-<date>.json`, oldest first. If a method or search filter is set, only matching events are exported. This keeps real payloads as test fixtures before retention deletes them. Each event has its headers as an object, its exact body as `body_base64`, the full body as `body_text` (`null` for binary bodies), and `body_json` when the body is JSON. Truncated events are flagged with `body_truncated: true`. Sender IP addresses are left out, because fixture files often end up in repositories. The file is built in your browser from a single API request.

### Checking a webhook's signature

An event's **Signature** tab checks the provider's signature against the stored raw body. It picks the provider from the event's headers: Stripe, GitHub, Shopify, Slack, Standard Webhooks / Svix (Clerk, Resend and others), Paystack or Monnify. For anything else, **Other** checks an HMAC-SHA256 or HMAC-SHA512 of the body against the header you choose. Paste the signing secret and click **Check**. It shows the received and expected signatures side by side, and a hint for the usual mistakes, such as using an API key instead of the signing secret.

The check runs in your browser with WebCrypto. The secret is never sent to the Worker or saved, and is forgotten when you reload the page. Truncated events can't be checked, because part of the body is missing. Monnify doesn't sign sandbox webhooks, so only live Monnify events can be checked. Choosing Monnify on a sandbox event says so.

If a Stripe, Slack or Standard Webhooks event was signed more than 5 minutes ago, the tab warns you: their libraries reject old timestamps by default. A replay of it to code that uses those libraries fails even when the signature matches.

### Replaying one event from the terminal

Each event in the dashboard has two copy buttons:

- **Copy replay command** copies a command like the one below. It fetches the stored event and sends its exact bytes and headers to your local server, prints the response, and exits. It exits 0 on a 2xx or 3xx response and 1 otherwise, so you can use it in scripts. Add `--no-append-path` to send to `--target` without the event's subpath. These replays don't appear in the dashboard's Replays tab.

  ```bash
  HOOKBOX_TOKEN=YOUR_ADMIN_TOKEN npx hookbox-cli replay <event-id> \
    --url https://hookbox.<your-subdomain>.workers.dev --target http://localhost:3000
  ```

- **Copy as cURL** copies a `curl` command for the event, aimed at the replay target box (or `http://localhost:3000` if the box is empty) and honouring **Append path**. Text bodies appear as readable `--data-raw` text. Binary bodies, and bodies with CR line endings, are passed through `base64 --decode` so every byte still matches the signature. It needs no token to run, but anyone you share it with can resend the webhook. For a truncated event, the command sends only the stored part and starts with a warning comment.

## Limits

The defaults are sized for the **Cloudflare free plan**, where a D1 database can hold at most **500 MB**. All of them are `vars` in `wrangler.jsonc`, with defaults in `src/limits.ts`.

| Var | Default | What it does |
| --- | --- | --- |
| `MAX_BODY_BYTES` | `131072` (128 KB) | Larger bodies are stored truncated and flagged. The sender still gets the endpoint's configured response. A truncated event can't be replayed or auto-forwarded with its raw body, but you can replay it with an edited payload. |
| `MAX_EVENTS_PER_ENDPOINT` | `200` | Each endpoint keeps only its newest N events. |
| `EVENT_RETENTION_DAYS` | `7` | A daily cron (03:17 UTC) deletes older events and their replays. `0` keeps them forever. |
| `STORAGE_LIMIT_MB` | `500` | Only sets the full mark of the dashboard's storage gauge. |

The worst case is about 45 MB per endpoint (200 events × a 128 KB body stored as base64 plus a text preview). In practice webhooks are a few KB, so the database rarely gets close. The **storage gauge** at the bottom of the sidebar shows the database size against the limit, turning amber at 70% and red at 90%. It updates whenever the endpoint list reloads and never polls.

- **Storage failures** never turn into a `500` for the sender: the endpoint's configured response is still returned, with `x-hookbox-stored: false` in place of `x-hookbox-event-id`. If the database fills up, events silently stop being stored, which is what the gauge is there to warn about.
- **Cron triggers** are free (up to 5 per account on the free plan). Each deleted row counts as one D1 write.

### Checking the free-plan CPU limit

Free Workers get **10 ms of CPU per request**, and encoding large bodies costs CPU. `wrangler dev` doesn't enforce the limit, so after deploying, run:

```bash
npx wrangler login   # once, so the script can tail your Worker
HOOKBOX_TOKEN=YOUR_ADMIN_TOKEN npm run cpu-check -- --url https://hookbox.<your-subdomain>.workers.dev
```

Keep the `--` after `cpu-check`, and after `relay` for the relay. npm keeps any flags before it for itself, prints `Unknown cli config "--url"`, and never passes them on. For `cpu-check` you can also pass just the URL: `npm run cpu-check https://hookbox.<your-subdomain>.workers.dev`.

The script creates a temporary endpoint and starts `wrangler tail`. It then sends JSON payloads of 1, 64, 128, 256 and 512 KB (3 of each), prints whether Cloudflare reported each request as `ok` or `exceededCpu` with its median and max CPU time, and deletes the endpoint. It uses about 20 Worker requests. If any size fails, it tells you which `MAX_BODY_BYTES` to set. If nothing failed but some requests went over 10 ms, it prints a ⚠ warning rather than ✓: Cloudflare lets occasional requests over the limit through, so check whether the median is over 10 ms too and re-run with `--repeats 10` before lowering the limit. Options: `--sizes 1,32,64`, `--repeats 5`, `--worker <name>`, and `--no-tail`, which only checks that each request was answered.

## Testing

```bash
npm test
```

The tests run inside workerd, the real Workers runtime, through `@cloudflare/vitest-plugin`, using local D1 and Durable Objects. They need no Cloudflare account and never touch your deployed data. `vitest.config.ts` sets a test `ADMIN_TOKEN` and a 1 KB `MAX_BODY_BYTES`, and `test/setup.ts` applies the migrations.

- `test/integration/auth.test.ts`: Bearer tokens, signed session cookies (tampering, forged expiry, token rotation), and failing closed without `ADMIN_TOKEN`.
- `test/integration/ingest.test.ts`: configured responses, exact raw bytes, truncation, retention, and answering the sender when storage fails.
- `test/integration/replay.test.ts`: server replay keeps the bytes and signatures, drops Cloudflare headers, records errors, and refuses raw replay of truncated events. Outbound `fetch` is stubbed.
- `test/integration/curl.test.ts`: the "Copy as cURL" route: target, subpath and query, signature headers, the truncation warning, and refusing bad targets.
- `test/integration/hub.test.ts`: live dashboard push, single-relay forwarding and failover, forward results, relay replay round trips, and the keep-alive auto-response.

The CLI relay's tests run on Node in a separate vitest project. Its logic lives in `cli/lib.ts`. `cli/commands.ts` connects that logic to the process, the WebSocket and `cloudflared`. Two thin entry points share it: `cli/relay.ts` for `npm run relay` in a clone, and `cli/hookbox.ts` for the `hookbox-cli` npm package. `npm run build:cli` bundles the package into `dist-cli/` as a single file with no dependencies.

- `test/cli/lib.test.ts`: argument parsing, allowed replay origins (including LAN targets, other ports, non-http schemes and redirects), the startup token and slug check, and auto-forward and replay sent to a real local HTTP server.
- `test/cli/relay-process.test.ts`: runs the real CLI as a child process and checks its exit codes and messages for `--help`, bad arguments, a wrong token and an unknown slug, plus `replay <event-id>` end to end.
- `test/cli/package.test.ts`: builds the npm package, packs it with `npm pack`, installs the tarball into an empty project and runs the installed `hookbox` command: its file list, version, help, exit codes, a wrong token, and `replay` end to end.
- `test/cli/export.test.ts`: runs the exact export code the dashboard inlines (`src/export.ts`) and checks the order, exact bytes, full text and JSON, binary and truncated bodies, and that sender IPs are left out.
- `test/cli/signatures.test.ts`: runs the exact signature-check code the dashboard inlines (`src/signatures.ts`) against signatures computed independently with `node:crypto`, for every provider, with right and wrong secrets and changed bodies.
- `test/cli/curl.test.ts`: runs the generated curl commands through `sh` and `curl` against a local server and checks it receives the exact bytes, including quotes, `$`, backticks, non-ASCII text, CRLF and binary bodies.

Run one side with `npx vitest run --project worker` or `--project cli`.

`npm run typecheck` checks the two sides separately. `tsconfig.json` covers the Worker with Workers types only, and `tsconfig.cli.json` covers the CLI with Node types only. The CLI may import only the runtime-neutral `src/types.ts` and `src/forwarding.ts`.

**CI:** `.github/workflows/ci.yml` runs typecheck, tests and a `wrangler deploy --dry-run` build on Node 22 and 24, for every push to `main` and every pull request. It needs no Cloudflare account or secrets.

**Dependencies:** Dependabot opens grouped update PRs every Monday (`.github/dependabot.yml`), and CI tests each one. Wrangler and the `@cloudflare/*` packages move together in one PR. Dependabot doesn't change `compatibility_date`, so `test/repo/self-hosting.test.ts` fails once it is more than 180 days old. Bump the date in `wrangler.jsonc` when that happens.

**Releasing:** move the CHANGELOG's "Unreleased" entries under a new `## [x.y.z] - date` heading, run `npm version x.y.z --no-git-tag-version`, and commit. Then push a tag:

```bash
git tag -a vx.y.z -m "vx.y.z"
git push origin vx.y.z
```

`.github/workflows/release.yml` checks that the tag matches `package.json`, runs the same checks as CI, and publishes a GitHub release with that version's CHANGELOG section as its notes. It then builds `hookbox-cli` and publishes it to npm with provenance, through npm trusted publishing, so no npm token is stored in GitHub. If npm already has that version, it skips the publish. A test fails if `package.json`'s version has no CHANGELOG section, so the two can't drift apart.

The package's version always equals the root `package.json`'s, because `scripts/build-cli.ts` generates its manifest. The repo itself is `"private": true`, so `npm publish` at the root fails instead of publishing the Worker app.

## Security

To report a vulnerability, use the repository's **Security** tab and choose **Report a vulnerability**. Please don't open a public issue. See [SECURITY.md](SECURITY.md) for what's in scope.

## License

[MIT](LICENSE). You may use, modify and self-host Hookbox freely, including commercially, as long as the copyright notice stays with the code.
