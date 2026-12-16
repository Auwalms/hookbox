#!/usr/bin/env node
/**
 * Sends realistic, signed dummy webhooks from GitHub, Slack, Discord and
 * Stripe to your Hookbox endpoints: for demos, screenshots and trying out
 * the Signature tab. Everything in them is made up.
 *
 *   npm run demo:webhooks -- --github <slug> --slack <slug> --discord <slug> --stripe <slug>
 *
 * Options: --url (default http://127.0.0.1:8787), --count per provider
 * (default 10), --delay between requests in ms (default 150). Give any
 * subset of the providers. Webhook URLs need no token.
 *
 * Payload shapes, headers and signing schemes follow each provider's docs:
 * GitHub (X-Hub-Signature-256), Slack Events API (v0 signature), Discord
 * webhook events (Ed25519, X-Signature-Ed25519) and Stripe (Stripe-Signature).
 * The script prints the dummy signing secrets so you can paste them into the
 * Signature tab; Discord's key is new on every run.
 */
import { createHmac, generateKeyPairSync, randomUUID, sign, type KeyObject } from 'node:crypto';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';

export const PROVIDERS = ['github', 'slack', 'discord', 'stripe'] as const;
export type Provider = (typeof PROVIDERS)[number];

export const DEMO_SECRETS = {
  github: 'demo-github-webhook-secret',
  slack: 'demo-slack-signing-secret',
  stripe: 'whsec_demo0hookbox0signing0secret',
};

export interface DemoRequest {
  event: string;
  headers: Record<string, string>;
  body: string;
}

/** Deterministic pseudo-random numbers, so a seed always gives the same payloads. */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

type Rand = () => number;
const pick = <T>(r: Rand, list: readonly T[]): T => list[Math.floor(r() * list.length)];
const int = (r: Rand, min: number, max: number) => min + Math.floor(r() * (max - min + 1));
const chars = (r: Rand, n: number, alphabet: string) => Array.from({ length: n }, () => pick(r, alphabet.split(''))).join('');
const hex = (r: Rand, n: number) => chars(r, n, '0123456789abcdef');
const alnum = (r: Rand, n: number) => chars(r, n, 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789');
const digits = (r: Rand, n: number) => String(int(r, 1, 9)) + chars(r, n - 1, '0123456789');
const hmacHex = (key: string, data: string) => createHmac('sha256', key).update(data).digest('hex');

const PEOPLE = ['ada-dev', 'kemi-codes', 'tunde-ops', 'grace-qa', 'linus-bot', 'zainab-pm', 'chidi-fe', 'amara-be'];
const REPOS = ['acme/storefront', 'acme/payments-api', 'acme/mobile-app', 'acme/infra'];
const ISSUE_TITLES = ['Checkout button unresponsive on Safari', 'Webhook retries flood the queue', 'Add dark mode to settings', 'Flaky test in payments suite', 'Upgrade Node to 24'];
const PR_TITLES = ['Fix rounding in invoice totals', 'Add idempotency keys to refunds', 'Refactor webhook handler', 'Bump dependencies', 'Cache exchange rates'];
const COMMITS = ['fix: handle empty cart', 'feat: add refund endpoint', 'chore: bump deps', 'test: cover webhook retries', 'docs: update README'];
const MESSAGES = ['Deploy to staging is done :rocket:', 'Can someone review my PR?', 'Standup in 5 minutes', 'The payments dashboard looks great', 'Who owns the webhook alerts?'];
const CUSTOMERS = [['Ada Lovelace', 'ada@example.com'], ['Kemi Adebayo', 'kemi@example.com'], ['Tunde Bello', 'tunde@example.com'], ['Grace Okafor', 'grace@example.com']];

// ---------------------------------------------------------------- GitHub

function githubUser(r: Rand, login = pick(r, PEOPLE)) {
  const id = int(r, 1000000, 99999999);
  return {
    login,
    id,
    node_id: 'U_kgDO' + alnum(r, 6),
    avatar_url: `https://avatars.githubusercontent.com/u/${id}?v=4`,
    html_url: `https://github.com/${login}`,
    type: 'User',
    site_admin: false,
  };
}

function githubRepo(r: Rand, fullName: string) {
  const [owner, name] = fullName.split('/');
  return {
    id: int(r, 100000000, 999999999),
    node_id: 'R_kgDO' + alnum(r, 6),
    name,
    full_name: fullName,
    private: true,
    owner: { login: owner, id: int(r, 1000000, 9999999), type: 'Organization' },
    html_url: `https://github.com/${fullName}`,
    default_branch: 'main',
  };
}

function githubPayload(r: Rand, i: number, nowSec: number): [string, unknown] {
  const repoName = pick(r, REPOS);
  const repository = githubRepo(r, repoName);
  const sender = githubUser(r);
  const iso = new Date(nowSec * 1000).toISOString().replace('.000', '');
  switch (i % 4) {
    case 0: {
      const before = hex(r, 40);
      const after = hex(r, 40);
      const commit = {
        id: after,
        tree_id: hex(r, 40),
        message: pick(r, COMMITS),
        timestamp: iso,
        url: `https://github.com/${repoName}/commit/${after}`,
        author: { name: sender.login, email: `${sender.login}@users.noreply.github.com`, username: sender.login },
        added: [],
        removed: [],
        modified: ['src/index.ts'],
      };
      return ['push', {
        ref: 'refs/heads/main',
        before,
        after,
        created: false,
        deleted: false,
        forced: false,
        base_ref: null,
        compare: `https://github.com/${repoName}/compare/${before.slice(0, 12)}...${after.slice(0, 12)}`,
        commits: [commit],
        head_commit: commit,
        pusher: { name: sender.login, email: `${sender.login}@users.noreply.github.com` },
        repository,
        sender,
      }];
    }
    case 1: {
      const number = int(r, 10, 999);
      return ['issues', {
        action: 'opened',
        issue: {
          url: `https://api.github.com/repos/${repoName}/issues/${number}`,
          html_url: `https://github.com/${repoName}/issues/${number}`,
          id: int(r, 1000000000, 2999999999),
          node_id: 'I_kwDO' + alnum(r, 10),
          number,
          title: pick(r, ISSUE_TITLES),
          user: sender,
          labels: [{ name: pick(r, ['bug', 'enhancement', 'good first issue']) }],
          state: 'open',
          comments: 0,
          created_at: iso,
          updated_at: iso,
          body: 'Steps to reproduce are in the description. This is dummy data from Hookbox.',
        },
        repository,
        sender,
      }];
    }
    case 2: {
      const number = int(r, 10, 999);
      return ['pull_request', {
        action: 'opened',
        number,
        pull_request: {
          url: `https://api.github.com/repos/${repoName}/pulls/${number}`,
          html_url: `https://github.com/${repoName}/pull/${number}`,
          id: int(r, 1000000000, 2999999999),
          node_id: 'PR_kwDO' + alnum(r, 10),
          number,
          state: 'open',
          draft: false,
          title: pick(r, PR_TITLES),
          user: sender,
          head: { ref: 'feature/' + hex(r, 6), sha: hex(r, 40) },
          base: { ref: 'main', sha: hex(r, 40) },
          created_at: iso,
          additions: int(r, 1, 400),
          deletions: int(r, 0, 200),
          changed_files: int(r, 1, 12),
        },
        repository,
        sender,
      }];
    }
    default:
      return ['star', { action: 'created', starred_at: iso, repository, sender }];
  }
}

function githubRequest(r: Rand, i: number, nowSec: number): DemoRequest {
  const [event, payload] = githubPayload(r, i, nowSec);
  const body = JSON.stringify(payload);
  return {
    event,
    body,
    headers: {
      'content-type': 'application/json',
      'user-agent': 'GitHub-Hookshot/' + hex(r, 7),
      'x-github-event': event,
      'x-github-delivery': randomUUID(),
      'x-github-hook-id': digits(r, 9),
      'x-github-hook-installation-target-id': digits(r, 9),
      'x-github-hook-installation-target-type': 'repository',
      'x-hub-signature-256': 'sha256=' + hmacHex(DEMO_SECRETS.github, body),
    },
  };
}

// ----------------------------------------------------------------- Slack

function slackRequest(r: Rand, i: number, nowSec: number): DemoRequest {
  const team = 'T0' + chars(r, 9, 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789');
  const user = 'U0' + chars(r, 9, 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789');
  const channel = 'C0' + chars(r, 9, 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789');
  const ts = `${nowSec}.${digits(r, 6)}`;
  let event: Record<string, unknown>;
  switch (i % 4) {
    case 0:
      event = { type: 'message', channel, user, text: pick(r, MESSAGES), ts, event_ts: ts, channel_type: 'channel' };
      break;
    case 1:
      event = {
        type: 'reaction_added',
        user,
        reaction: pick(r, ['thumbsup', 'eyes', 'white_check_mark', 'tada']),
        item_user: 'U0' + chars(r, 9, 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'),
        item: { type: 'message', channel, ts: `${nowSec - int(r, 60, 3600)}.${digits(r, 6)}` },
        event_ts: ts,
      };
      break;
    case 2:
      event = { type: 'app_mention', user, text: '<@U0HOOKBOX1> what is the status of the deploy?', ts, channel, event_ts: ts };
      break;
    default:
      event = { type: 'member_joined_channel', user, channel, channel_type: 'C', team, event_ts: ts };
  }
  const payload = {
    token: alnum(r, 24),
    team_id: team,
    context_team_id: team,
    context_enterprise_id: null,
    api_app_id: 'A0' + chars(r, 9, 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'),
    event,
    type: 'event_callback',
    event_id: 'Ev0' + chars(r, 9, 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'),
    event_time: nowSec,
    authorizations: [{ enterprise_id: null, team_id: team, user_id: 'U0HOOKBOX1', is_bot: true, is_enterprise_install: false }],
    is_ext_shared_channel: false,
    event_context: '4-' + alnum(r, 40),
  };
  const body = JSON.stringify(payload);
  return {
    event: String(event.type),
    body,
    headers: {
      'content-type': 'application/json',
      'user-agent': 'Slackbot 1.0 (+https://api.slack.com/robots)',
      'x-slack-request-timestamp': String(nowSec),
      'x-slack-signature': 'v0=' + hmacHex(DEMO_SECRETS.slack, `v0:${nowSec}:${body}`),
    },
  };
}

// --------------------------------------------------------------- Discord

const snowflake = (r: Rand) => digits(r, 19);

function discordUser(r: Rand) {
  const username = pick(r, PEOPLE).replace('-', '_');
  return { id: snowflake(r), username, global_name: username, avatar: hex(r, 32), discriminator: '0', public_flags: 0 };
}

function discordRequest(r: Rand, i: number, nowSec: number, applicationId: string, key: KeyObject): DemoRequest {
  const timestamp = new Date(nowSec * 1000).toISOString().replace('Z', '');
  let event: { type: string; timestamp: string; data: unknown };
  switch (i % 3) {
    case 0:
      event = {
        type: 'APPLICATION_AUTHORIZED',
        timestamp,
        data: {
          integration_type: 0,
          scopes: ['applications.commands', 'bot'],
          user: discordUser(r),
          guild: { id: snowflake(r), name: pick(r, ['Acme Devs', 'Payments Guild', 'Hookbox Testers']), owner_id: snowflake(r) },
        },
      };
      break;
    case 1: {
      const user = discordUser(r);
      event = {
        type: 'ENTITLEMENT_CREATE',
        timestamp,
        data: {
          id: snowflake(r),
          sku_id: snowflake(r),
          application_id: applicationId,
          user_id: user.id,
          type: 8,
          deleted: false,
          consumed: false,
          gift_code_flags: 0,
          promotion_id: null,
          starts_at: null,
          ends_at: null,
        },
      };
      break;
    }
    default:
      event = { type: 'APPLICATION_DEAUTHORIZED', timestamp, data: { user: discordUser(r) } };
  }
  const body = JSON.stringify({ version: 1, application_id: applicationId, type: 1, event });
  const ts = String(nowSec);
  return {
    event: event.type,
    body,
    headers: {
      'content-type': 'application/json',
      'user-agent': 'Discord-Webhook/1.0 (+https://discord.com)',
      'x-signature-timestamp': ts,
      'x-signature-ed25519': sign(null, Buffer.from(ts + body), key).toString('hex'),
    },
  };
}

// ---------------------------------------------------------------- Stripe

function stripeObject(r: Rand, i: number, nowSec: number): [string, Record<string, unknown>] {
  const [name, email] = pick(r, CUSTOMERS);
  const customer = 'cus_' + alnum(r, 14);
  const amount = int(r, 5, 500) * 100;
  const currency = pick(r, ['usd', 'gbp', 'ngn']);
  switch (i % 4) {
    case 0:
      return ['customer.created', {
        id: customer,
        object: 'customer',
        balance: 0,
        created: nowSec,
        currency: null,
        default_source: null,
        delinquent: false,
        email,
        invoice_prefix: alnum(r, 8).toUpperCase(),
        invoice_settings: { default_payment_method: null, footer: null },
        livemode: false,
        metadata: {},
        name,
        preferred_locales: [],
        tax_exempt: 'none',
      }];
    case 1: {
      const id = 'pi_3' + alnum(r, 23);
      return ['payment_intent.succeeded', {
        id,
        object: 'payment_intent',
        amount,
        amount_received: amount,
        capture_method: 'automatic',
        client_secret: `${id}_secret_${alnum(r, 25)}`,
        created: nowSec,
        currency,
        customer,
        description: 'Order #' + int(r, 1000, 9999),
        latest_charge: 'ch_3' + alnum(r, 23),
        livemode: false,
        metadata: { order_id: String(int(r, 1000, 9999)) },
        payment_method: 'pm_1' + alnum(r, 23),
        payment_method_types: ['card'],
        status: 'succeeded',
      }];
    }
    case 2:
      return ['invoice.paid', {
        id: 'in_1' + alnum(r, 23),
        object: 'invoice',
        amount_due: amount,
        amount_paid: amount,
        amount_remaining: 0,
        created: nowSec - 60,
        currency,
        customer,
        customer_email: email,
        customer_name: name,
        livemode: false,
        metadata: {},
        number: alnum(r, 8).toUpperCase() + '-000' + int(r, 1, 9),
        status: 'paid',
        status_transitions: { finalized_at: nowSec - 60, paid_at: nowSec },
        subtotal: amount,
        total: amount,
      }];
    default:
      return ['charge.refunded', {
        id: 'ch_3' + alnum(r, 23),
        object: 'charge',
        amount,
        amount_refunded: amount,
        created: nowSec - 3600,
        currency,
        customer,
        livemode: false,
        paid: true,
        payment_intent: 'pi_3' + alnum(r, 23),
        refunded: true,
        status: 'succeeded',
      }];
  }
}

function stripeRequest(r: Rand, i: number, nowSec: number): DemoRequest {
  const [type, object] = stripeObject(r, i, nowSec);
  const body = JSON.stringify(
    {
      id: 'evt_1' + alnum(r, 23),
      object: 'event',
      api_version: '2026-11-17.clover',
      created: nowSec,
      data: { object },
      livemode: false,
      pending_webhooks: 1,
      request: { id: 'req_' + alnum(r, 14), idempotency_key: randomUUID() },
      type,
    },
    null,
    2
  );
  return {
    event: type,
    body,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'user-agent': 'Stripe/1.0 (+https://stripe.com/docs/webhooks)',
      'stripe-signature': `t=${nowSec},v1=${hmacHex(DEMO_SECRETS.stripe, `${nowSec}.${body}`)}`,
    },
  };
}

// ------------------------------------------------------------ Assembling

export interface DiscordKeys {
  applicationId: string;
  privateKey: KeyObject;
  /** Hex, as Discord shows it in the Developer Portal. */
  publicKeyHex: string;
}

export function discordKeys(): DiscordKeys {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const raw = publicKey.export({ format: 'der', type: 'spki' }).subarray(-32);
  return { applicationId: snowflake(rng(Date.now())), privateKey, publicKeyHex: raw.toString('hex') };
}

/** The i-th demo webhook for a provider, signed as of `nowSec`. */
export function buildRequest(provider: Provider, i: number, nowSec: number, seed: number, discord: DiscordKeys): DemoRequest {
  const r = rng(seed * 1000 + i * 7 + PROVIDERS.indexOf(provider));
  switch (provider) {
    case 'github':
      return githubRequest(r, i, nowSec);
    case 'slack':
      return slackRequest(r, i, nowSec);
    case 'discord':
      return discordRequest(r, i, nowSec, discord.applicationId, discord.privateKey);
    case 'stripe':
      return stripeRequest(r, i, nowSec);
  }
}

export interface Options {
  url: string;
  count: number;
  delayMs: number;
  slugs: Partial<Record<Provider, string>>;
}

export function parseOptions(argv: string[]): Options {
  const { values } = parseArgs({
    args: argv,
    options: {
      url: { type: 'string', default: 'http://127.0.0.1:8787' },
      count: { type: 'string', default: '10' },
      delay: { type: 'string', default: '150' },
      github: { type: 'string' },
      slack: { type: 'string' },
      discord: { type: 'string' },
      stripe: { type: 'string' },
    },
  });
  const count = Number(values.count);
  const delayMs = Number(values.delay);
  if (!Number.isInteger(count) || count < 1 || count > 100) throw new Error('--count must be a whole number from 1 to 100');
  if (!Number.isFinite(delayMs) || delayMs < 0) throw new Error('--delay must be a number of milliseconds');
  const slugs: Options['slugs'] = {};
  for (const p of PROVIDERS) if (values[p]) slugs[p] = values[p];
  if (!Object.keys(slugs).length) throw new Error('give at least one of --github, --slack, --discord, --stripe <slug>');
  return { url: values.url.replace(/\/+$/, ''), count, delayMs, slugs };
}

/* istanbul ignore next -- network I/O, exercised by running the script */
async function main() {
  let opts: Options;
  try {
    opts = parseOptions(process.argv.slice(2));
  } catch (err) {
    console.error((err as Error).message);
    console.error('Usage: npm run demo:webhooks -- --github <slug> --slack <slug> --discord <slug> --stripe <slug> [--url ...] [--count 10]');
    process.exit(1);
  }
  const discord = discordKeys();
  const seed = Date.now() % 100000;
  let failed = 0;
  for (const provider of PROVIDERS) {
    const slug = opts.slugs[provider];
    if (!slug) continue;
    console.log(`\n${provider} → ${opts.url}/h/${slug}`);
    for (let i = 0; i < opts.count; i++) {
      const req = buildRequest(provider, i, Math.floor(Date.now() / 1000), seed, discord);
      try {
        const res = await fetch(`${opts.url}/h/${slug}`, { method: 'POST', headers: req.headers, body: req.body });
        if (!res.ok) failed++;
        console.log(`  ${String(i + 1).padStart(2)}. ${req.event.padEnd(26)} ${res.status}`);
      } catch (err) {
        failed++;
        console.log(`  ${String(i + 1).padStart(2)}. ${req.event.padEnd(26)} failed: ${(err as Error).message}`);
      }
      if (opts.delayMs) await new Promise((r) => setTimeout(r, opts.delayMs));
    }
  }
  console.log('\nDummy signing secrets, for the Signature tab:');
  console.log(`  GitHub:  ${DEMO_SECRETS.github}`);
  console.log(`  Slack:   ${DEMO_SECRETS.slack}`);
  console.log(`  Stripe:  ${DEMO_SECRETS.stripe}`);
  console.log(`  Discord: Ed25519 public key ${discord.publicKeyHex} (new each run; Hookbox doesn't check Discord signatures)`);
  if (failed) {
    console.error(`\n${failed} request(s) failed. Is Hookbox running at ${opts.url}, and are the slugs right?`);
    process.exit(1);
  }
}

/* istanbul ignore if -- runs only when the file is executed as a script */
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
