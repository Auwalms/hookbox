<p align="center"><img src="docs/icon.svg" width="96" height="96" alt="Hookbox icon: a white hook on a blue square" /></p>

<h1 align="center">Hookbox</h1>

<p align="center">
  <a href="https://github.com/Auwalms/hookbox/actions/workflows/ci.yml"><img src="https://github.com/Auwalms/hookbox/actions/workflows/ci.yml/badge.svg" alt="CI status" /></a>
  <a href="https://codecov.io/gh/Auwalms/hookbox"><img src="https://codecov.io/gh/Auwalms/hookbox/graph/badge.svg" alt="Test coverage" /></a>
  <a href="https://www.npmjs.com/package/hookbox-cli"><img src="https://img.shields.io/npm/v/hookbox-cli" alt="hookbox-cli on npm" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue" alt="MIT license" /></a>
</p>

Your own webhook inbox. Point any service's webhooks at Hookbox, watch them arrive live, check their signatures, and send them to the app on your laptop, again and again, without asking the provider to resend.

It runs on **your** Cloudflare account, fits the **free plan**, and only you can see it. Overview: **[auwalms.github.io/hookbox](https://auwalms.github.io/hookbox/)**.

![The Hookbox dashboard: endpoints, a live list of received webhooks, and the selected event's body](site/screenshot.png)


## What it does

- **Catches webhooks** at a permanent URL like `https://hookbox.<you>.workers.dev/h/<slug>`, storing the exact bytes, headers and query.
- **Shows them live** in a dashboard, with search, method filters and JSON formatting.
- **Relays them to localhost**: `npx hookbox-cli relay` forwards each webhook to your local app as it arrives. No open ports needed.
- **Replays them** to localhost, a tunnel or any URL, byte for byte, so provider signatures still verify.
- **Checks signatures** for Stripe, GitHub, Shopify, Slack, Standard Webhooks / Svix, Paystack, Monnify or any HMAC, in your browser.
- **Exports events** as JSON test fixtures, and copies any event as a `curl` command.

## Quick start

You need your own Hookbox first. [Deploy one](#one-click) with one click, free. Then:

1. **Open your dashboard** at `https://hookbox.<you>.workers.dev` and sign in with your admin token.
2. **Create an endpoint**, for example "Stripe test". Leave the slug blank to get a random, private one.
3. **Copy its webhook URL** from the top of the page and paste it into your provider's webhook settings (Stripe, Monnify, GitHub…).
4. **Trigger an event** at the provider. It appears in the dashboard straight away.
5. **Send it to your local app.** Start your app, click **Copy CLI Relay Cmd**, add your token, and run it:
   ```bash
   HOOKBOX_TOKEN=<your-admin-token> npx hookbox-cli relay \
     --url https://hookbox.<you>.workers.dev --slug <slug> --target http://localhost:3000
   ```
   Leave it running. Every new webhook now reaches `localhost:3000` with the same path, headers and body.

Then, while you debug:

| To… | Use |
| --- | --- |
| Resend an event after changing your code | **Replay** on the event |
| Check you have the right signing secret | the event's **Signature** tab |
| Resend from a terminal or script | **Copy replay command** or **Copy as cURL** |
| Keep real payloads as test fixtures | **Export** (events are deleted after 7 days) |

Tips: use one endpoint per provider and environment (say, "Monnify sandbox" and "Monnify live"). Monnify doesn't sign sandbox webhooks, so only live ones can be checked in the Signature tab.

## The CLI: `hookbox-cli`

Published on npm as [`hookbox-cli`](https://www.npmjs.com/package/hookbox-cli). It needs Node.js 22.19 or later and has no dependencies. Run it with `npx hookbox-cli …`, or install it with `npm install -g hookbox-cli` and run `hookbox …`.

```bash
# Forward live webhooks to your app (runs until you stop it)
hookbox relay --url <hookbox-url> --slug <slug> --target http://localhost:3000

# Send one stored event to your app, then exit (0 on 2xx/3xx, 1 otherwise)
hookbox replay <event-id> --url <hookbox-url> --target http://localhost:3000
```

Set your token in `HOOKBOX_TOKEN`. It's sent as a header, never in a URL. Avoid `--token`, since other users on the machine can see command-line flags.

| `relay` option | What it does |
| --- | --- |
| `--target <url>` | Where to send webhooks. Default `http://localhost:3000`. |
| `--tunnel` | Also start a Cloudflare quick tunnel ([`cloudflared`](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/) required) and show its public URL in the dashboard. |
| `--no-forward` | Don't forward live webhooks; only handle replays you start from the dashboard. |
| `--allow-origin <origins>` | Let dashboard replays reach other origins too. By default they may only go to `--target` or the tunnel, so a leaked token can't reach the rest of your network. |

If several relays are running for one endpoint, only the newest forwards live webhooks, so your app never gets duplicates. In a clone of this repo, `npm run relay -- …` runs the same CLI from source. Keep the `--`.

## Set up your own Hookbox

You need a free Cloudflare account. Hookbox creates a Worker, a D1 database and a Durable Object in **your** account; nothing is shared with anyone.

### One click

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/Auwalms/hookbox)

1. Click the button and sign in to Cloudflare and GitHub (or GitLab). Cloudflare copies this repo into your account, creates the database and deploys.
2. When it asks for **`ADMIN_TOKEN`**, enter a strong password: 24+ random characters, e.g. from `openssl rand -base64 32`. Save it in your password manager. Hookbox refuses to run with a short or placeholder token.
3. Open the URL it gives you (`https://hookbox.<you>.workers.dev`), sign in with that token, and follow the [Quick start](#quick-start).

Every push to your copy redeploys it automatically.

### From the terminal

You need Node.js 22.19+ and Git.

```bash
git clone https://github.com/Auwalms/hookbox.git && cd hookbox
npm ci
npx wrangler login                  # authorize your Cloudflare account
npx wrangler d1 create hookbox-db   # if asked to add it to the config, answer No
npm run deploy                      # applies migrations, then deploys; prints your URL
git restore wrangler.jsonc          # discard the database ID Wrangler may write in
```

Then set your admin token. Until you do, everything except webhook URLs answers `503`.

```bash
openssl rand -base64 32               # save this in your password manager
npx wrangler secret put ADMIN_TOKEN   # paste it when asked; works immediately
```

Check it: `curl -s -o /dev/null -w "%{http_code}\n" https://hookbox.<you>.workers.dev/api/endpoints` should print `401`. Now follow the [Quick start](#quick-start).

**Webhook URLs use the endpoint's slug, not its name.** An endpoint named "Stripe" with a random slug is at `/h/k3x9…`, not `/h/stripe`. An unknown slug returns `404 Unknown webhook endpoint`.

### Updating

Your data, token and URL carry over. [CHANGELOG.md](CHANGELOG.md) says what changed in each version; read every entry since yours.

**If you used the button,** your copy doesn't follow this repo by itself. Pull new releases into it, and the push redeploys:

```bash
git remote add upstream https://github.com/Auwalms/hookbox.git   # once, in a clone of your copy
git pull upstream main     # or a release: git pull upstream v0.3.0
git push                   # Cloudflare redeploys and applies new migrations
```

If `wrangler.jsonc` conflicts, keep your copy's `database_id` line.

**If you deployed from the terminal:**

```bash
git pull && npm ci
npm run deploy             # applies any new migrations, then deploys
git restore wrangler.jsonc
```

To stay on a release, `git checkout v0.3.0` (for example) instead of pulling.

### Removing it

```bash
npx wrangler delete hookbox         # the Worker
npx wrangler d1 delete hookbox-db   # the database and every captured event
```

## Keeping it private

- **Only the admin token gets in.** The dashboard, API, live updates and relay all need it. With no token set, a deployed Hookbox refuses all of them rather than running open.
- **Webhook URLs are public, by design,** so providers can reach them. Anyone with a URL can send to it but can't read anything. Random slugs keep URLs unguessable. If one leaks, delete the endpoint and make a new one.
- **To rotate the token,** run `npx wrangler secret put ADMIN_TOKEN` again. Everyone is signed out at once.
- **Signing secrets you type in the Signature tab never leave your browser.**
- **The free plan can't bill you.** If someone floods your URLs, requests just fail once the daily free limit is reached.

## Limits

Sized for Cloudflare's free plan (500 MB database, 10 ms CPU per request). Change them under `vars` in `wrangler.jsonc`.

| Setting | Default | Meaning |
| --- | --- | --- |
| `MAX_BODY_BYTES` | 128 KB | Bigger bodies are stored cut short and flagged. Their sender still gets a normal response. |
| `MAX_EVENTS_PER_ENDPOINT` | 200 | Each endpoint keeps its newest 200 events. |
| `EVENT_RETENTION_DAYS` | 7 | A daily job deletes older events. `0` keeps them forever. |
| `STORAGE_LIMIT_MB` | 500 | The "full" mark of the storage gauge in the sidebar. |

A cut-short event can't be replayed as received or have its signature checked, but you can replay it with an edited body. If storing ever fails, the sender still gets its response, with `x-hookbox-stored: false`. To measure CPU use on your own deployment, run `npm run cpu-check` (see [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md#checking-the-free-plan-cpu-limit)).

## Contributing

[docs/DEVELOPMENT.md](docs/DEVELOPMENT.md) covers running Hookbox locally, the project layout, tests, CI and releases. In short: `npm run dev` to run it, and `npm run typecheck && npm test` before a pull request.

**Tested:** over 200 tests, run in Cloudflare's real Workers runtime and on Node.js. CI fails any change that drops coverage below 80%; the coverage badge above shows the current figure. `npm run test:coverage` shows the full report. [What's measured, and what isn't](docs/DEVELOPMENT.md#coverage).

To report a security problem, use the repository's **Security** tab → **Report a vulnerability**, not a public issue. See [SECURITY.md](SECURITY.md).

## License

[MIT](LICENSE). Use, change and self-host it freely, including commercially, as long as the copyright notice stays with the code.
