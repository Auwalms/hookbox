import { Hono } from 'hono';
import { getCookie, setCookie, deleteCookie } from 'hono/cookie';
import {
  arrayBufferToBase64,
  clearEndpointEvents,
  createEndpoint,
  decodeTextPreview,
  deleteEndpoint,
  deleteEvent,
  deleteEventsReceivedBefore,
  getDatabaseSizeBytes,
  getEndpoint,
  getEvent,
  insertEvent,
  insertReplay,
  listEndpoints,
  listEvents,
  listReplays,
  updateEndpoint,
} from './db';
import { EndpointHub } from './hub';
import type { Env } from './env';
import { buildCurlCommand } from './curl';
import { buildTargetUrl, sanitizeForwardHeaders } from './forwarding';
import { readLimits } from './limits';
import { executeServerReplay } from './replay';
import { renderDashboardHtml } from './ui';
import type { EventRecord, RelayReplayResponse, RelayStatusPayload, ReplayRecord } from './types';

const app = new Hono<{ Bindings: Env }>();

const COOKIE_NAME = 'hookbox_session';
// Earlier versions stored the raw admin token under this name; it is deleted
// on login/logout and never read.
const LEGACY_COOKIE_NAME = 'hookbox_token';

function timingSafeEqual(a: string, b: string): boolean {
  const enc = new TextEncoder();
  const ab = enc.encode(a);
  const bb = enc.encode(b);
  if (ab.length !== bb.length) return false;
  let diff = 0;
  for (let i = 0; i < ab.length; i++) {
    diff |= ab[i] ^ bb[i];
  }
  return diff === 0;
}

const LOCAL_HOSTNAMES = new Set(['localhost', '127.0.0.1', '[::1]']);

/** Shorter tokens are refused on a public host. `openssl rand -base64 32` gives 44 characters. */
export const MIN_TOKEN_LENGTH = 24;

/**
 * Example and placeholder values that appear in this repo or its docs. A
 * deploy flow (such as the Deploy to Cloudflare button) could pre-fill one,
 * and anyone could then sign in, so they're refused like a missing token.
 */
const PLACEHOLDER_TOKENS = new Set(['dev-secret-change-me', 'change-me', 'changeme', 'your-admin-token', 'your_admin_token']);

/** Why ADMIN_TOKEN can't protect a public instance, or null if it can. */
export function weakTokenReason(token: string | undefined): string | null {
  const t = token?.trim() ?? '';
  if (!t) return 'ADMIN_TOKEN is not set.';
  if (PLACEHOLDER_TOKENS.has(t.toLowerCase())) return 'ADMIN_TOKEN is still a placeholder value from the docs.';
  if (t.length < MIN_TOKEN_LENGTH) return `ADMIN_TOKEN is shorter than ${MIN_TOKEN_LENGTH} characters.`;
  return null;
}

/**
 * 'token'         ADMIN_TOKEN is usable; requests must present it.
 * 'open-local'    No token, but the request is to localhost (wrangler dev): allow.
 * 'misconfigured' On a public host with no token, a placeholder or a short
 *                 one: refuse everything (fail closed).
 * On localhost any non-empty token is accepted, so local dev can use a short one.
 */
type AuthMode = 'token' | 'open-local' | 'misconfigured';

function getAuthMode(req: Request, env: Env): AuthMode {
  const local = LOCAL_HOSTNAMES.has(new URL(req.url).hostname);
  if (env.ADMIN_TOKEN?.trim() && (local || weakTokenReason(env.ADMIN_TOKEN) === null)) return 'token';
  return local ? 'open-local' : 'misconfigured';
}

function misconfiguredError(env: Env): string {
  return (
    `${weakTokenReason(env.ADMIN_TOKEN)} Hookbox refuses dashboard and API access on a public host until it has ` +
    `a strong token (${MIN_TOKEN_LENGTH}+ random characters). Generate one with: openssl rand -base64 32, ` +
    'then set it with: npx wrangler secret put ADMIN_TOKEN (or in the Worker\'s Settings → Variables and Secrets).'
  );
}

// ---------- Sessions ----------
// The dashboard cookie holds `<expiry>.<HMAC-SHA256(ADMIN_TOKEN, expiry)>`, never
// the token itself. It is stateless (no D1 writes, which matters on the free
// plan), expires on its own, and rotating ADMIN_TOKEN invalidates every session.
const SESSION_TTL_SECONDS = 60 * 60 * 24 * 30;

async function signSession(secret: string, expiresAt: number): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(`hookbox-session:${expiresAt}`));
  return arrayBufferToBase64(sig).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function createSessionValue(secret: string): Promise<string> {
  const expiresAt = Math.floor(Date.now() / 1000) + SESSION_TTL_SECONDS;
  return `${expiresAt}.${await signSession(secret, expiresAt)}`;
}

async function isValidSession(value: string, secret: string): Promise<boolean> {
  const dot = value.indexOf('.');
  if (dot <= 0) return false;
  const expiresAt = Number(value.slice(0, dot));
  if (!Number.isInteger(expiresAt) || expiresAt <= Date.now() / 1000) return false;
  return timingSafeEqual(value.slice(dot + 1), await signSession(secret, expiresAt));
}

/**
 * Accepts `Authorization: Bearer <ADMIN_TOKEN>` (CLI, scripts) or a signed
 * session cookie (dashboard). Tokens in the query string are not accepted,
 * so the token never lands in URLs or access logs.
 */
async function isAuthorized(req: Request, env: Env, sessionCookie?: string): Promise<boolean> {
  const mode = getAuthMode(req, env);
  if (mode === 'open-local') return true;
  if (mode === 'misconfigured') return false;
  const expected = env.ADMIN_TOKEN!.trim();

  const authHeader = req.headers.get('Authorization');
  if (authHeader?.startsWith('Bearer ')) {
    const token = authHeader.slice(7).trim();
    if (timingSafeEqual(token, expected)) return true;
  }

  if (sessionCookie && (await isValidSession(sessionCookie, expected))) return true;

  return false;
}

function getHubStub(env: Env, slug: string): DurableObjectStub {
  const id = env.ENDPOINT_HUB.idFromName(slug);
  return env.ENDPOINT_HUB.get(id);
}

// ---------- Web Dashboard ----------
app.get('/', (c) => {
  return c.html(renderDashboardHtml());
});

// ---------- Public Webhook Ingest ----------
async function handleIngest(c: any) {
  const slug = c.req.param('slug');
  const endpoint = await getEndpoint(c.env.DB, slug);
  if (!endpoint) {
    // Public: says nothing about other endpoints, only how URLs are formed.
    return c.json(
      {
        error: 'Unknown webhook endpoint',
        slug,
        hint:
          'No endpoint has this slug. Webhook URLs use the endpoint slug, not its display name; ' +
          'copy the exact URL from the dashboard.',
      },
      404
    );
  }

  const url = new URL(c.req.url);
  const prefix = `/h/${slug}`;
  const subpath = url.pathname.startsWith(prefix)
    ? url.pathname.slice(prefix.length) || '/'
    : '/';

  const headersObj: Record<string, string> = {};
  c.req.raw.headers.forEach((value: string, key: string) => {
    headersObj[key.toLowerCase()] = value;
  });

  // D1 rows are capped at ~2 MB and base64 adds a third, so store at most
  // MAX_BODY_BYTES of the body. Truncated events are flagged and cannot be
  // replayed with their raw body (signatures would not verify anyway).
  const limits = readLimits(c.env);
  const maxBodyBytes = limits.maxBodyBytes;
  const rawBuffer: ArrayBuffer = await c.req.raw.arrayBuffer();
  const truncated = rawBuffer.byteLength > maxBodyBytes;
  const storedBuffer = truncated ? rawBuffer.slice(0, maxBodyBytes) : rawBuffer;
  const bodyBase64 = arrayBufferToBase64(storedBuffer);
  const bodyText = decodeTextPreview(storedBuffer);

  const event: EventRecord = {
    id: crypto.randomUUID(),
    endpoint_id: endpoint.id,
    method: c.req.method.toUpperCase(),
    path: subpath,
    query: url.search ? url.search.slice(1) : '',
    headers: JSON.stringify(headersObj),
    body_base64: bodyBase64,
    body_text: bodyText,
    body_size: rawBuffer.byteLength,
    body_truncated: truncated ? 1 : 0,
    content_type: c.req.header('content-type') ?? null,
    source_ip:
      c.req.header('cf-connecting-ip') ??
      c.req.header('x-forwarded-for')?.split(',')[0]?.trim() ??
      null,
    received_at: new Date().toISOString(),
  };

  const maxEvents = limits.maxEventsPerEndpoint;
  // Never let a storage failure turn into a 500 for the webhook sender:
  // log it and still answer with the endpoint's configured response.
  let stored = true;
  try {
    await insertEvent(c.env.DB, event, maxEvents);
  } catch (err) {
    stored = false;
    console.error(
      `[ingest] failed to store event for /h/${slug} (${rawBuffer.byteLength} B):`,
      err instanceof Error ? err.message : err
    );
  }

  if (stored) {
    const stub = getHubStub(c.env, endpoint.id);
    const notifyPromise = stub
      .fetch('https://hub/notify-event', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ event }),
      })
      .catch(() => {});

    if (c.executionCtx?.waitUntil) {
      c.executionCtx.waitUntil(notifyPromise);
    } else {
      await notifyPromise;
    }
  }

  if (endpoint.response_delay_ms > 0) {
    await new Promise((resolve) => setTimeout(resolve, endpoint.response_delay_ms));
  }

  const respHeaders = new Headers();
  try {
    const parsed = JSON.parse(endpoint.response_headers) as Record<string, string>;
    for (const [k, v] of Object.entries(parsed)) {
      respHeaders.set(k, String(v));
    }
  } catch {
    respHeaders.set('content-type', 'application/json');
  }
  if (stored) {
    respHeaders.set('x-hookbox-event-id', event.id);
  } else {
    respHeaders.set('x-hookbox-stored', 'false');
  }

  return new Response(endpoint.response_body, {
    status: endpoint.response_status,
    headers: respHeaders,
  });
}

app.all('/h/:slug', handleIngest);
app.all('/h/:slug/*', handleIngest);

// ---------- Auth Endpoints ----------
app.get('/api/auth/status', async (c) => {
  const mode = getAuthMode(c.req.raw, c.env);
  if (mode === 'misconfigured') {
    return c.json({
      authRequired: true,
      authenticated: false,
      misconfigured: true,
      error: misconfiguredError(c.env),
    });
  }
  const authenticated = await isAuthorized(c.req.raw, c.env, getCookie(c, COOKIE_NAME));
  return c.json({ authRequired: mode === 'token', authenticated, misconfigured: false });
});

app.post('/api/auth/login', async (c) => {
  const mode = getAuthMode(c.req.raw, c.env);
  if (mode === 'misconfigured') {
    return c.json({ error: misconfiguredError(c.env) }, 503);
  }
  if (mode === 'open-local') {
    return c.json({ ok: true, authRequired: false });
  }
  const expected = c.env.ADMIN_TOKEN!.trim();
  const body = (await c.req.json().catch(() => ({}))) as { token?: string };
  if (!body.token || !timingSafeEqual(body.token.trim(), expected)) {
    return c.json({ error: 'Invalid admin token' }, 401);
  }
  const isHttps = new URL(c.req.url).protocol === 'https:';
  setCookie(c, COOKIE_NAME, await createSessionValue(expected), {
    httpOnly: true,
    sameSite: 'Lax',
    secure: isHttps,
    path: '/',
    maxAge: SESSION_TTL_SECONDS,
  });
  deleteCookie(c, LEGACY_COOKIE_NAME, { path: '/' });
  return c.json({ ok: true });
});

app.post('/api/auth/logout', (c) => {
  deleteCookie(c, COOKIE_NAME, { path: '/' });
  deleteCookie(c, LEGACY_COOKIE_NAME, { path: '/' });
  return c.json({ ok: true });
});

// ---------- Protected API & WebSocket Middleware ----------
app.use('/api/*', async (c, next) => {
  if (c.req.path.startsWith('/api/auth/')) {
    return next();
  }
  if (getAuthMode(c.req.raw, c.env) === 'misconfigured') {
    return c.json({ error: misconfiguredError(c.env) }, 503);
  }
  if (!(await isAuthorized(c.req.raw, c.env, getCookie(c, COOKIE_NAME)))) {
    return c.json({ error: 'Unauthorized' }, 401);
  }
  return next();
});

app.use('/ws/*', async (c, next) => {
  if (getAuthMode(c.req.raw, c.env) === 'misconfigured') {
    return c.json({ error: misconfiguredError(c.env) }, 503);
  }
  if (!(await isAuthorized(c.req.raw, c.env, getCookie(c, COOKIE_NAME)))) {
    return c.json({ error: 'Unauthorized' }, 401);
  }
  return next();
});

// ---------- WebSocket Endpoint ----------
app.get('/ws/:slug', async (c) => {
  const slug = c.req.param('slug');
  const endpoint = await getEndpoint(c.env.DB, slug);
  if (!endpoint) {
    return c.json({ error: 'Endpoint not found' }, 404);
  }

  const incomingUrl = new URL(c.req.url);
  const hubUrl = new URL('https://hub/ws');
  hubUrl.searchParams.set('role', incomingUrl.searchParams.get('role') === 'relay' ? 'relay' : 'ui');
  hubUrl.searchParams.set('endpointId', endpoint.id);
  for (const key of ['clientId', 'target', 'autoForward', 'tunnelUrl']) {
    const val = incomingUrl.searchParams.get(key);
    if (val !== null) hubUrl.searchParams.set(key, val);
  }

  const stub = getHubStub(c.env, endpoint.id);
  return stub.fetch(hubUrl.toString(), {
    headers: c.req.raw.headers,
  });
});

// ---------- Endpoints CRUD ----------
app.get('/api/endpoints', async (c) => {
  const endpoints = await listEndpoints(c.env.DB);
  return c.json({ endpoints });
});

app.post('/api/endpoints', async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as {
    id?: string;
    name?: string;
    response_status?: number;
    response_headers?: Record<string, string>;
    response_body?: string;
    response_delay_ms?: number;
    tunnel_url?: string | null;
  };
  try {
    const endpoint = await createEndpoint(c.env.DB, body);
    return c.json({ endpoint }, 201);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Failed to create endpoint';
    const status = message.includes('UNIQUE') ? 409 : 400;
    return c.json({ error: status === 409 ? 'Endpoint slug already exists' : message }, status);
  }
});

app.get('/api/endpoints/:slug', async (c) => {
  const slug = c.req.param('slug');
  const endpoint = await getEndpoint(c.env.DB, slug);
  if (!endpoint) return c.json({ error: 'Endpoint not found' }, 404);

  let relayStatus: RelayStatusPayload = { connected: false, relays: [] };
  try {
    const res = await getHubStub(c.env, endpoint.id).fetch('https://hub/status');
    if (res.ok) relayStatus = (await res.json()) as RelayStatusPayload;
  } catch {
    // Ignore
  }

  return c.json({ endpoint, relayStatus });
});

app.patch('/api/endpoints/:slug', async (c) => {
  const slug = c.req.param('slug');
  const body = (await c.req.json().catch(() => ({}))) as {
    name?: string;
    response_status?: number;
    response_headers?: Record<string, string>;
    response_body?: string;
    response_delay_ms?: number;
    tunnel_url?: string | null;
  };
  const endpoint = await updateEndpoint(c.env.DB, slug, body);
  if (!endpoint) return c.json({ error: 'Endpoint not found' }, 404);
  return c.json({ endpoint });
});

app.delete('/api/endpoints/:slug', async (c) => {
  const slug = c.req.param('slug');
  const deleted = await deleteEndpoint(c.env.DB, slug);
  if (!deleted) return c.json({ error: 'Endpoint not found' }, 404);
  // Disconnect its dashboards and relays, so a relay exits instead of
  // reconnecting to a missing endpoint forever (wasting free-plan requests).
  await getHubStub(c.env, slug)
    .fetch('https://hub/close-all', { method: 'POST' })
    .catch(() => {});
  return c.json({ ok: true });
});

// ---------- Storage ----------
// Database size against the free-plan limit, plus the limits keeping it in
// check. One trivial D1 read; the dashboard calls it on load and refresh.
app.get('/api/storage', async (c) => {
  const limits = readLimits(c.env);
  const usedBytes = await getDatabaseSizeBytes(c.env.DB);
  return c.json({ usedBytes, ...limits });
});

// ---------- Events & Replays ----------
app.get('/api/endpoints/:slug/events', async (c) => {
  const slug = c.req.param('slug');
  const endpoint = await getEndpoint(c.env.DB, slug);
  if (!endpoint) return c.json({ error: 'Endpoint not found' }, 404);

  const limit = Number.parseInt(c.req.query('limit') ?? '100', 10) || 100;
  const method = c.req.query('method') || undefined;
  const search = c.req.query('search') || undefined;

  const events = await listEvents(c.env.DB, endpoint.id, { limit, method, search });
  return c.json({ events });
});

app.delete('/api/endpoints/:slug/events', async (c) => {
  const slug = c.req.param('slug');
  const deleted = await clearEndpointEvents(c.env.DB, slug);
  return c.json({ ok: true, deleted });
});

app.get('/api/events/:id', async (c) => {
  const event = await getEvent(c.env.DB, c.req.param('id'));
  if (!event) return c.json({ error: 'Event not found' }, 404);
  const replays = await listReplays(c.env.DB, event.id);
  return c.json({ event, replays });
});

// A curl command that resends the event to `target` (default localhost:3000),
// with the same path, query and header handling as a server replay.
app.get('/api/events/:id/curl', async (c) => {
  const event = await getEvent(c.env.DB, c.req.param('id'));
  if (!event) return c.json({ error: 'Event not found' }, 404);

  let url: string;
  try {
    const target = c.req.query('target')?.trim() || 'http://localhost:3000';
    if (!/^https?:\/\//i.test(target)) throw new Error('not http(s)');
    url = buildTargetUrl(target, event.path, event.query, c.req.query('appendSubpath') !== 'false');
  } catch {
    return c.json({ error: 'Invalid target URL' }, 400);
  }

  const command = buildCurlCommand({
    method: event.method,
    url,
    headers: JSON.parse(event.headers) as Record<string, string>,
    bodyBase64: event.body_base64,
    truncatedFrom: event.body_truncated ? event.body_size : undefined,
  });
  return c.text(command + '\n');
});

app.delete('/api/events/:id', async (c) => {
  const deleted = await deleteEvent(c.env.DB, c.req.param('id'));
  if (!deleted) return c.json({ error: 'Event not found' }, 404);
  return c.json({ ok: true });
});

app.post('/api/events/:id/replay', async (c) => {
  const event = await getEvent(c.env.DB, c.req.param('id'));
  if (!event) return c.json({ error: 'Event not found' }, 404);

  const body = (await c.req.json().catch(() => ({}))) as {
    targetUrl?: string;
    via?: 'server' | 'relay';
    clientId?: string;
    appendSubpath?: boolean;
    method?: string;
    headers?: Record<string, string>;
    bodyText?: string;
    useRawBody?: boolean;
  };

  if (!body.targetUrl?.trim()) {
    return c.json({ error: 'targetUrl is required' }, 400);
  }

  let resolvedTargetUrl: string;
  try {
    resolvedTargetUrl = buildTargetUrl(
      body.targetUrl.trim(),
      event.path,
      event.query,
      body.appendSubpath !== false
    );
  } catch {
    return c.json({ error: 'Invalid targetUrl' }, 400);
  }

  const via = body.via === 'relay' ? 'relay' : 'server';
  const method = (body.method || event.method).toUpperCase();
  const headers = sanitizeForwardHeaders(
    body.headers ?? (JSON.parse(event.headers) as Record<string, string>)
  );

  const usingEditedBody = body.useRawBody === false && typeof body.bodyText === 'string';
  if (event.body_truncated && !usingEditedBody) {
    return c.json(
      {
        error:
          `This event's body (${event.body_size} bytes) was larger than MAX_BODY_BYTES and only ` +
          'partly stored, so it cannot be replayed as received. Edit the payload to replay a custom body.',
      },
      422
    );
  }

  let bodyBase64 = event.body_base64;
  if (usingEditedBody) {
    const encoded = new TextEncoder().encode(body.bodyText!);
    bodyBase64 = arrayBufferToBase64(encoded);
  }

  let replay: ReplayRecord;

  if (via === 'relay') {
    const replayId = crypto.randomUUID();
    const stub = getHubStub(c.env, event.endpoint_id);
    const hubRes = await stub.fetch('https://hub/relay-replay', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        replayId,
        clientId: body.clientId,
        targetUrl: resolvedTargetUrl,
        method,
        path: event.path,
        query: event.query,
        headers,
        bodyBase64,
      }),
    });

    if (hubRes.status === 503) {
      const errJson = (await hubRes.json()) as { error?: string };
      return c.json({ error: errJson.error || 'No CLI relay connected' }, 503);
    }

    const relayResult = (await hubRes.json()) as RelayReplayResponse;
    replay = {
      id: replayId,
      event_id: event.id,
      target_url: resolvedTargetUrl,
      via: 'relay',
      status: relayResult.status,
      duration_ms: relayResult.durationMs,
      response_headers: JSON.stringify(relayResult.responseHeaders ?? {}),
      response_body: relayResult.responseBody ?? '',
      error: relayResult.error,
      replayed_at: new Date().toISOString(),
    };
  } else {
    replay = await executeServerReplay({
      event,
      targetUrl: resolvedTargetUrl,
      methodOverride: method,
      headersOverride: headers,
      bodyBase64Override: bodyBase64,
    });
  }

  try {
    await insertReplay(c.env.DB, replay);
  } catch (err) {
    // The event (or its whole endpoint) was deleted while the replay ran, so
    // there's nothing to attach the result to. Still show what happened.
    if (!(await getEvent(c.env.DB, event.id))) {
      return c.json({ error: 'The event was deleted while it was being replayed.', replay }, 410);
    }
    throw err;
  }

  const notifyPromise = getHubStub(c.env, event.endpoint_id)
    .fetch('https://hub/notify-replay', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ replay }),
    })
    .catch(() => {});

  if (c.executionCtx?.waitUntil) {
    c.executionCtx.waitUntil(notifyPromise);
  } else {
    await notifyPromise;
  }

  return c.json({ replay });
});

// ---------- Retention (daily cron) ----------
/**
 * Deletes events older than EVENT_RETENTION_DAYS (replays cascade).
 * Cron triggers are free; each deleted row counts as one D1 write, which is
 * at most the number of events stored, so it can't blow the write quota.
 */
export async function runRetention(env: Env, now: Date = new Date()): Promise<number> {
  const { retentionDays } = readLimits(env);
  if (retentionDays === 0) return 0;
  const cutoff = new Date(now.getTime() - retentionDays * 24 * 60 * 60 * 1000).toISOString();
  return deleteEventsReceivedBefore(env.DB, cutoff);
}

export { EndpointHub };
export default {
  fetch: app.fetch,
  async scheduled(_controller, env, ctx) {
    ctx.waitUntil(
      runRetention(env).then(
        (deleted) => console.log(`[retention] deleted ${deleted} expired event(s)`),
        (err) => console.error('[retention] failed:', err instanceof Error ? err.message : err)
      )
    );
  },
} satisfies ExportedHandler<Env>;
