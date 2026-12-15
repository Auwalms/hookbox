# hookbox-cli

The command-line relay for [Hookbox](https://github.com/Auwalms/hookbox), a self-hosted webhook inbox on Cloudflare Workers. It forwards webhooks that reach your Hookbox to a server on your machine, and replays captured events on demand.

You need your own Hookbox instance first. The [self-hosting guide](https://github.com/Auwalms/hookbox#self-hosting-on-cloudflare) sets one up on Cloudflare's free plan.

Requires Node.js 22.19 or later. No dependencies.

## Relay live webhooks to localhost

```bash
HOOKBOX_TOKEN=YOUR_ADMIN_TOKEN npx hookbox-cli relay \
  --url https://hookbox.<your-subdomain>.workers.dev \
  --slug <endpoint-slug> \
  --target http://localhost:3000
```

Each webhook that reaches `/h/<endpoint-slug>` is sent to `--target`, with the same method, subpath, query, headers and exact body bytes, so signatures still verify. The dashboard's **Copy CLI Relay Cmd** button fills this in for you.

- `--tunnel` also starts a Cloudflare quick tunnel (needs [`cloudflared`](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/)) and shows its public URL in the dashboard.
- `--no-forward` only handles replays you trigger from the dashboard.
- Dashboard replays may only go to the `--target` or tunnel origin. Use `--allow-origin` to allow others.

Pass the token through `HOOKBOX_TOKEN` rather than `--token`, because command-line flags are visible to other users through `ps`. It is sent as an `Authorization` header, never in a URL.

## Replay one event

```bash
HOOKBOX_TOKEN=YOUR_ADMIN_TOKEN npx hookbox-cli replay <event-id> \
  --url https://hookbox.<your-subdomain>.workers.dev --target http://localhost:3000
```

This sends the stored event to your local server, prints the response and exits: 0 for a 2xx or 3xx response, 1 otherwise. The event's **Copy replay command** button fills it in.

To skip `npx`, install it globally: `npm install -g hookbox-cli`, then run `hookbox relay ...` and `hookbox replay ...`. `hookbox --help` lists every option.

## License

MIT
