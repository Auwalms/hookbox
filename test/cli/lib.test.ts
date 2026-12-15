import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CliUsageError,
  PACKAGE_INVOCATION,
  allowedReplayOrigins,
  buildRelaySocketUrl,
  checkEndpoint,
  createSerialQueue,
  extractTunnelUrl,
  fetchEvent,
  handleIncomingEvent,
  handleReplayRequest,
  nextReconnectDelay,
  parseArgs,
  parseReplayArgs,
  replayExitCode,
  replayStoredEvent,
  type CliConfig,
} from '../../cli/lib';
import type { EventRecord, RelayReplayRequest } from '../../src/types';
import { closedPortOrigin, startServer } from './target-server';

// The handlers log every step; keep test output readable.
beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

function config(overrides: Partial<CliConfig> = {}): CliConfig {
  const parsed = parseArgs(['--slug', 'demo']);
  if (parsed === 'help') throw new Error('unreachable');
  return { ...parsed, ...overrides };
}

const b64 = (s: string | Uint8Array) => Buffer.from(s).toString('base64');

function event(overrides: Partial<EventRecord> = {}): EventRecord {
  return {
    id: 'evt-1',
    endpoint_id: 'demo',
    method: 'POST',
    path: '/webhooks/stripe',
    query: 'env=test',
    headers: JSON.stringify({
      'content-type': 'application/json',
      'stripe-signature': 't=1,v1=abc',
      host: 'hookbox.example.workers.dev',
      'cf-connecting-ip': '203.0.113.9',
    }),
    body_base64: b64('{"id":"evt_1"}'),
    body_text: '{"id":"evt_1"}',
    body_size: 14,
    body_truncated: 0,
    content_type: 'application/json',
    source_ip: '203.0.113.9',
    received_at: new Date().toISOString(),
    ...overrides,
  };
}

function replayRequest(targetUrl: string, overrides: Partial<RelayReplayRequest> = {}): RelayReplayRequest {
  return {
    type: 'replay:request',
    replayId: 'rep-1',
    targetUrl,
    method: 'POST',
    path: '/',
    query: '',
    headers: { 'content-type': 'text/plain', 'x-hub-signature-256': 'sha256=ff' },
    bodyBase64: b64('replayed-body'),
    ...overrides,
  };
}

describe('parseArgs', () => {
  it('applies defaults', () => {
    expect(parseArgs(['--slug', 'demo'])).toEqual({
      url: 'http://127.0.0.1:8787',
      slug: 'demo',
      target: 'http://localhost:3000',
      token: undefined,
      autoForward: true,
      spawnTunnel: false,
      tunnelUrl: null,
      extraAllowedOrigins: [],
    });
  });

  it('reads flags and strips trailing slashes', () => {
    const c = parseArgs([
      '--url', 'https://hookbox.example.dev/',
      '--slug', 'stripe',
      '--target', 'http://localhost:4000/',
      '--no-forward',
      '--tunnel',
      '--tunnel-url', 'https://abc.trycloudflare.com',
    ]);
    expect(c).toMatchObject({
      url: 'https://hookbox.example.dev',
      target: 'http://localhost:4000',
      autoForward: false,
      spawnTunnel: true,
      tunnelUrl: 'https://abc.trycloudflare.com',
    });
  });

  it('falls back to HOOKBOX_* environment variables, with flags taking precedence', () => {
    const env = { HOOKBOX_URL: 'https://env.dev', HOOKBOX_SLUG: 'env-slug', HOOKBOX_TOKEN: 'env-token' };
    expect(parseArgs([], env)).toMatchObject({ url: 'https://env.dev', slug: 'env-slug', token: 'env-token' });
    expect(parseArgs(['--slug', 'flag-slug', '--token', 'flag-token'], env)).toMatchObject({
      slug: 'flag-slug',
      token: 'flag-token',
    });
  });

  it('normalises --allow-origin values to origins', () => {
    const c = parseArgs(['--slug', 'd', '--allow-origin', 'http://localhost:4000/x, http://127.0.0.1:3000']);
    expect(c).toMatchObject({ extraAllowedOrigins: ['http://localhost:4000', 'http://127.0.0.1:3000'] });
  });

  it('returns "help" for -h and --help', () => {
    expect(parseArgs(['-h'])).toBe('help');
    expect(parseArgs(['--slug', 'd', '--help'])).toBe('help');
  });

  it.each([
    [[], /--slug is required/],
    [['--slug', 'd', '--target', 'localhost:3000'], /--target is not a valid URL/],
    [['--slug', 'd', '--url', 'nope'], /--url is not a valid URL/],
    [['--slug', 'd', '--allow-origin', 'not a url'], /--allow-origin value is not a valid URL/],
  ])('rejects %j', (argv, message) => {
    expect(() => parseArgs(argv as string[])).toThrow(CliUsageError);
    expect(() => parseArgs(argv as string[])).toThrow(message);
  });

  it('explains the `--` separator when npm swallowed the flags', () => {
    // `npm run relay --url https://h.dev --slug demo` reaches the relay as bare values.
    expect(() => parseArgs(['https://h.dev', 'demo'])).toThrow(/npm run relay -- --url/);
    // The installed `hookbox` command isn't run through npm, so the hint would be wrong there.
    expect(() => parseArgs(['https://h.dev', 'demo'], {}, PACKAGE_INVOCATION)).toThrow(/^--slug is required \(or set HOOKBOX_SLUG\)\.$/);
    // A genuinely missing --slug gets no npm hint.
    expect(() => parseArgs(['--url', 'https://h.dev'])).not.toThrow(/npm kept the flags/);
  });

  it('does not treat a valueless --token as the token "true"', () => {
    expect(parseArgs(['--slug', 'd', '--token'])).toMatchObject({ token: undefined });
  });
});

describe('allowedReplayOrigins', () => {
  it('allows the target origin by default, and nothing else', () => {
    expect([...allowedReplayOrigins(config({ target: 'http://localhost:3000/api' }), null)]).toEqual([
      'http://localhost:3000',
    ]);
  });

  it('adds the tunnel and --allow-origin origins', () => {
    const origins = allowedReplayOrigins(
      config({ extraAllowedOrigins: ['http://localhost:4000'] }),
      'https://abc.trycloudflare.com/path'
    );
    expect([...origins].sort()).toEqual(
      ['http://localhost:3000', 'http://localhost:4000', 'https://abc.trycloudflare.com'].sort()
    );
  });
});

describe('buildRelaySocketUrl', () => {
  it('uses wss for https, and never puts the token in the URL', () => {
    const url = new URL(
      buildRelaySocketUrl(
        config({ url: 'https://hookbox.example.dev', token: 'super-secret' }),
        'cli-abc',
        'https://t.trycloudflare.com'
      )
    );
    expect(url.protocol).toBe('wss:');
    expect(url.pathname).toBe('/ws/demo');
    expect(Object.fromEntries(url.searchParams)).toEqual({
      role: 'relay',
      clientId: 'cli-abc',
      target: 'http://localhost:3000',
      autoForward: 'true',
      tunnelUrl: 'https://t.trycloudflare.com',
    });
    expect(url.toString()).not.toContain('super-secret');
  });

  it('uses ws for http', () => {
    expect(buildRelaySocketUrl(config(), 'c', null)).toMatch(/^ws:\/\/127\.0\.0\.1:8787\/ws\/demo\?/);
  });
});

describe('small helpers', () => {
  it('backs off reconnects 1s → 2s → 4s → 8s → 10s cap', () => {
    const delays = [1000];
    for (let i = 0; i < 5; i++) delays.push(nextReconnectDelay(delays.at(-1)!));
    expect(delays).toEqual([1000, 2000, 4000, 8000, 10_000, 10_000]);
  });

  it('extracts the quick-tunnel URL from cloudflared output', () => {
    const log =
      '2026-12-15T08:00:00Z INF |  Your quick Tunnel has been created! Visit it at:\n' +
      '2026-12-15T08:00:00Z INF |  https://bright-owl-42.trycloudflare.com                    |';
    expect(extractTunnelUrl(log)).toBe('https://bright-owl-42.trycloudflare.com');
    expect(extractTunnelUrl('INF Starting tunnel')).toBeNull();
  });
});

describe('createSerialQueue (in-order forwarding)', () => {
  const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

  it('runs tasks one at a time in arrival order, even when earlier ones are slower', async () => {
    const queue = createSerialQueue();
    const log: string[] = [];
    const task = (name: string, ms: number) => async () => {
      log.push(`start ${name}`);
      await wait(ms);
      log.push(`end ${name}`);
    };
    await Promise.all([queue.push(task('a', 30)), queue.push(task('b', 1)), queue.push(task('c', 10))]);
    expect(log).toEqual(['start a', 'end a', 'start b', 'end b', 'start c', 'end c']);
  });

  it('keeps going after a task fails, and reports the error', async () => {
    const errors: unknown[] = [];
    const queue = createSerialQueue((e) => errors.push(e));
    const done: string[] = [];
    await Promise.all([
      queue.push(async () => {
        throw new Error('boom');
      }),
      queue.push(async () => {
        done.push('after');
      }),
    ]);
    expect(done).toEqual(['after']);
    expect(errors).toHaveLength(1);
  });

  it('reports how many tasks are waiting or running', async () => {
    const queue = createSerialQueue();
    const first = queue.push(() => wait(20));
    queue.push(() => wait(1));
    expect(queue.size).toBe(2);
    await first;
    await wait(10);
    expect(queue.size).toBe(0);
  });

  it('does not send the next webhook until localhost has answered the previous one', async () => {
    const order: string[] = [];
    const app = await startServer((req, res) => {
      order.push(`received ${req.url}`);
      // The first request is slow; later ones are instant.
      setTimeout(
        () => {
          order.push(`answered ${req.url}`);
          res.end('ok');
        },
        req.url === '/first' ? 80 : 0
      );
    });
    const queue = createSerialQueue();
    const c = config({ target: app.origin });
    await Promise.all(
      ['/first', '/second', '/third'].map((path) =>
        queue.push(() => handleIncomingEvent(() => {}, event({ path, query: '' }), c, true))
      )
    );
    expect(order).toEqual([
      'received /first',
      'answered /first',
      'received /second',
      'answered /second',
      'received /third',
      'answered /third',
    ]);
    await app.close();
  });
});

describe('checkEndpoint (startup check)', () => {
  const respondWith = (status: number, body: unknown = {}) =>
    startServer((_req, res) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    });

  it('sends the token as a Bearer header to the endpoint URL', async () => {
    const hookbox = await respondWith(200, { endpoint: {} });
    expect(await checkEndpoint(config({ url: hookbox.origin, token: 'tok' }))).toBeNull();
    expect(hookbox.requests[0].url).toBe('/api/endpoints/demo');
    expect(hookbox.requests[0].headers.authorization).toBe('Bearer tok');
    await hookbox.close();
  });

  it.each([
    [401, {}, /Unauthorized: set HOOKBOX_TOKEN/],
    [404, {}, /Endpoint "demo" does not exist/],
    [503, { error: 'ADMIN_TOKEN is not set.' }, /Server refused: ADMIN_TOKEN is not set\./],
  ])('is fatal on HTTP %i', async (status, body, message) => {
    const hookbox = await respondWith(status, body);
    expect(await checkEndpoint(config({ url: hookbox.origin }))).toMatch(message);
    await hookbox.close();
  });

  it('is not fatal when the server is unreachable (the reconnect loop retries)', async () => {
    expect(await checkEndpoint(config({ url: await closedPortOrigin() }))).toBeNull();
  });
});

describe('handleIncomingEvent (auto-forward)', () => {
  it('forwards raw bytes and signatures to target + subpath + query, then reports the result', async () => {
    const app = await startServer();
    const sent: any[] = [];
    const bytes = Uint8Array.from({ length: 256 }, (_, i) => i);

    await handleIncomingEvent(
      (m) => sent.push(m),
      event({ body_base64: b64(bytes), body_size: 256 }),
      config({ target: `${app.origin}/api` }),
      true
    );

    expect(app.requests).toHaveLength(1);
    const req = app.requests[0];
    expect(req.method).toBe('POST');
    expect(req.url).toBe('/api/webhooks/stripe?env=test');
    expect([...req.body]).toEqual([...bytes]);
    expect(req.headers['stripe-signature']).toBe('t=1,v1=abc');
    expect(req.headers['cf-connecting-ip']).toBeUndefined();
    expect(req.headers.host).toBe(new URL(app.origin).host); // not the Worker's host

    expect(sent).toEqual([
      expect.objectContaining({
        type: 'relay:forward_result',
        eventId: 'evt-1',
        targetUrl: `${app.origin}/api/webhooks/stripe?env=test`,
        status: 200,
        responseBody: 'target-ok',
        error: null,
      }),
    ]);
    await app.close();
  });

  it('does not forward when another relay was chosen', async () => {
    const app = await startServer();
    const sent: any[] = [];
    await handleIncomingEvent((m) => sent.push(m), event(), config({ target: app.origin }), false);
    expect(app.requests).toHaveLength(0);
    expect(sent).toHaveLength(0);
    await app.close();
  });

  it('does not forward with --no-forward', async () => {
    const app = await startServer();
    const sent: any[] = [];
    await handleIncomingEvent((m) => sent.push(m), event(), config({ target: app.origin, autoForward: false }), true);
    expect(app.requests).toHaveLength(0);
    expect(sent).toHaveLength(0);
    await app.close();
  });

  it('skips truncated events and reports why', async () => {
    const app = await startServer();
    const sent: any[] = [];
    await handleIncomingEvent(
      (m) => sent.push(m),
      event({ body_truncated: 1, body_size: 700_000 }),
      config({ target: app.origin }),
      true
    );
    expect(app.requests).toHaveLength(0);
    expect(sent[0]).toMatchObject({ type: 'relay:forward_result', status: null });
    expect(sent[0].error).toContain('exceeded MAX_BODY_BYTES');
    await app.close();
  });

  it('reports a connection error when localhost is down', async () => {
    const sent: any[] = [];
    await handleIncomingEvent((m) => sent.push(m), event(), config({ target: await closedPortOrigin() }), true);
    expect(sent[0]).toMatchObject({ type: 'relay:forward_result', status: null });
    expect(sent[0].error).toBeTruthy();
  });

  it('sends no body for GET events', async () => {
    const app = await startServer();
    await handleIncomingEvent(() => {}, event({ method: 'GET' }), config({ target: app.origin }), true);
    expect(app.requests[0].method).toBe('GET');
    expect(app.requests[0].body.length).toBe(0);
    await app.close();
  });
});

describe('handleReplayRequest (dashboard replay via relay)', () => {
  it('replays to an allowed origin and returns the response', async () => {
    const app = await startServer();
    const sent: any[] = [];

    await handleReplayRequest(
      (m) => sent.push(m),
      replayRequest(`${app.origin}/hooks`),
      allowedReplayOrigins(config({ target: app.origin }), null)
    );

    expect(app.requests[0].url).toBe('/hooks');
    expect(app.requests[0].body.toString()).toBe('replayed-body');
    expect(app.requests[0].headers['x-hub-signature-256']).toBe('sha256=ff');
    expect(sent).toEqual([
      expect.objectContaining({
        type: 'replay:response',
        replayId: 'rep-1',
        status: 200,
        responseBody: 'target-ok',
        responseHeaders: expect.objectContaining({ 'x-from': 'target' }),
        error: null,
      }),
    ]);
    await app.close();
  });

  it('refuses a LAN host that is not allowed, without sending anything', async () => {
    const lanService = await startServer(); // stands in for e.g. a router admin page
    const app = await startServer();
    const sent: any[] = [];

    await handleReplayRequest(
      (m) => sent.push(m),
      replayRequest(`${lanService.origin}/admin`),
      allowedReplayOrigins(config({ target: app.origin }), null)
    );

    expect(lanService.requests).toHaveLength(0);
    expect(sent[0]).toMatchObject({ type: 'replay:response', replayId: 'rep-1', status: null });
    expect(sent[0].error).toContain(`Refused: ${lanService.origin} is not an allowed replay target`);
    expect(sent[0].error).toContain('--allow-origin');
    await lanService.close();
    await app.close();
  });

  it('treats the same host on a different port as a different origin', async () => {
    const sent: any[] = [];
    await handleReplayRequest(
      (m) => sent.push(m),
      replayRequest('http://localhost:3001/'),
      allowedReplayOrigins(config({ target: 'http://localhost:3000' }), null)
    );
    expect(sent[0].error).toContain('Refused');
  });

  it('allows an origin added with --allow-origin', async () => {
    const extra = await startServer();
    const sent: any[] = [];
    await handleReplayRequest(
      (m) => sent.push(m),
      replayRequest(`${extra.origin}/x`),
      allowedReplayOrigins(config({ extraAllowedOrigins: [extra.origin] }), null)
    );
    expect(extra.requests).toHaveLength(1);
    expect(sent[0]).toMatchObject({ status: 200, error: null });
    await extra.close();
  });

  it('refuses non-http schemes even when the allowed target is one too', async () => {
    // Opaque-origin URLs all have origin "null"; they must never match each other.
    const sent: any[] = [];
    const allowed = allowedReplayOrigins(config(), null);
    allowed.add('null'); // what a pre-fix allowlist could contain
    await handleReplayRequest((m) => sent.push(m), replayRequest('localhost:22'), allowed);
    expect(sent[0].error).toContain('Refused');
  });

  it('refuses a malformed target URL', async () => {
    const sent: any[] = [];
    await handleReplayRequest(
      (m) => sent.push(m),
      replayRequest('not a url'),
      allowedReplayOrigins(config(), null)
    );
    expect(sent[0].error).toContain('Refused: not a url');
  });

  it('does not follow redirects off the allowed origin', async () => {
    const elsewhere = await startServer();
    const app = await startServer((_req, res) => {
      res.writeHead(302, { location: `${elsewhere.origin}/stolen` });
      res.end();
    });
    const sent: any[] = [];

    await handleReplayRequest(
      (m) => sent.push(m),
      replayRequest(`${app.origin}/`),
      allowedReplayOrigins(config({ target: app.origin }), null)
    );

    expect(elsewhere.requests).toHaveLength(0);
    expect(sent[0]).toMatchObject({ status: 302 });
    await elsewhere.close();
    await app.close();
  });
});

describe('parseReplayArgs (relay replay <event-id>)', () => {
  it('reads the event ID, flags and env vars', () => {
    expect(
      parseReplayArgs(['evt-1', '--url', 'https://h.example.dev/', '--target', 'http://localhost:4000/'], {
        HOOKBOX_TOKEN: 'secret',
      })
    ).toEqual({
      url: 'https://h.example.dev',
      eventId: 'evt-1',
      target: 'http://localhost:4000',
      token: 'secret',
      appendSubpath: true,
    });
  });

  it('accepts the event ID after the flags, and --no-append-path', () => {
    const parsed = parseReplayArgs(['--no-append-path', 'evt-2'], {});
    expect(parsed).toMatchObject({ eventId: 'evt-2', appendSubpath: false, target: 'http://localhost:3000' });
  });

  it('explains a missing ID, and rejects extra arguments and bad URLs', () => {
    expect(() => parseReplayArgs([], {})).toThrow(/needs an event ID[\s\S]*Copy replay command/);
    expect(() => parseReplayArgs(['a', 'b'], {})).toThrow('Unexpected argument: b');
    expect(() => parseReplayArgs(['a', '--target', 'localhost:3000'], {})).toThrow('--target is not a valid URL');
    expect(parseReplayArgs(['--help'], {})).toBe('help');
  });
});

describe('fetchEvent', () => {
  const cfg = (url: string) => ({ url, eventId: 'evt 1', token: 'tok' });

  it('fetches the event with the token as a Bearer header', async () => {
    const hookbox = await startServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ event: event(), replays: [] }));
    });
    expect((await fetchEvent(cfg(hookbox.origin))).id).toBe('evt-1');
    expect(hookbox.requests[0].url).toBe('/api/events/evt%201');
    expect(hookbox.requests[0].headers.authorization).toBe('Bearer tok');
    await hookbox.close();
  });

  it.each([
    [401, 'Unauthorized: set HOOKBOX_TOKEN'],
    [404, 'Event "evt 1" not found'],
    [503, 'Server refused: Hookbox is misconfigured'],
  ])('turns HTTP %i into a readable error', async (status, message) => {
    const hookbox = await startServer((_req, res) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'Hookbox is misconfigured' }));
    });
    await expect(fetchEvent(cfg(hookbox.origin))).rejects.toThrow(message);
    await hookbox.close();
  });

  it('says when the server cannot be reached', async () => {
    await expect(fetchEvent(cfg(await closedPortOrigin()))).rejects.toThrow(/^Could not reach http:\/\/127\.0\.0\.1/);
  });
});

describe('replayStoredEvent', () => {
  it('sends the stored bytes and signature headers to target + path + query', async () => {
    const app = await startServer();
    const bytes = new Uint8Array([0, 255, 13, 10, 1]);
    const result = await replayStoredEvent(event({ body_base64: b64(bytes) }), {
      target: app.origin + '/base',
      appendSubpath: true,
    });
    expect(result).toMatchObject({ status: 200, error: null, targetUrl: `${app.origin}/base/webhooks/stripe?env=test` });
    expect([...app.requests[0].body]).toEqual([...bytes]);
    expect(app.requests[0].headers['stripe-signature']).toBe('t=1,v1=abc');
    expect(app.requests[0].headers['cf-connecting-ip']).toBeUndefined();
    expect(replayExitCode(result)).toBe(0);
    await app.close();
  });

  it('refuses a truncated event without sending anything', async () => {
    const app = await startServer();
    const result = await replayStoredEvent(event({ body_truncated: 1, body_size: 500_000 }), {
      target: app.origin,
      appendSubpath: false,
    });
    expect(result.error).toMatch(/500000 B\) exceeded MAX_BODY_BYTES/);
    expect(app.requests).toHaveLength(0);
    expect(replayExitCode(result)).toBe(1);
    await app.close();
  });

  it('exits 1 on 4xx/5xx and on no response', () => {
    const r = { durationMs: 1, responseHeaders: {}, responseBody: '', error: null };
    expect(replayExitCode({ ...r, status: 302 })).toBe(0);
    expect(replayExitCode({ ...r, status: 400 })).toBe(1);
    expect(replayExitCode({ ...r, status: null, error: 'ECONNREFUSED' })).toBe(1);
  });
});
