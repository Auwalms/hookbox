import { Hono } from 'hono';
import { getCookie, setCookie, deleteCookie } from 'hono/cookie';
import {
  arrayBufferToBase64,
  clearEndpointEvents,
  createEndpoint,
  decodeTextPreview,
  deleteEndpoint,
  deleteEvent,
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
import { buildTargetUrl, executeServerReplay, sanitizeForwardHeaders } from './replay';
import { renderDashboardHtml } from './ui';
import type { Env, EventRecord, RelayReplayResponse, RelayStatusPayload, ReplayRecord } from './types';

const app = new Hono<{ Bindings: Env }>();

const COOKIE_NAME = 'hookbox_token';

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
const DEFAULT_MAX_BODY_BYTES = 512 * 1024;

/**
 * 'token'         ADMIN_TOKEN is set; requests must present it.
 * 'open-local'    No token, but the request is to localhost (wrangler dev): allow.
 * 'misconfigured' No token on a public host: refuse everything (fail closed).
 */
type AuthMode = 'token' | 'open-local' | 'misconfigured';

function getAuthMode(req: Request, env: Env): AuthMode {
  if (env.ADMIN_TOKEN?.trim()) return 'token';
  return LOCAL_HOSTNAMES.has(new URL(req.url).hostname) ? 'open-local' : 'misconfigured';
}

const MISCONFIGURED_ERROR =
  'ADMIN_TOKEN is not set. Hookbox refuses dashboard and API access on a public host without it. ' +
  'Run: npx wrangler secret put ADMIN_TOKEN';

function isAuthorized(req: Request, env: Env, cookieToken?: string): boolean {
  const mode = getAuthMode(req, env);
  if (mode === 'open-local') return true;
  if (mode === 'misconfigured') return false;
  const expected = env.ADMIN_TOKEN!.trim();

  const authHeader = req.headers.get('Authorization');
  if (authHeader?.startsWith('Bearer ')) {
    const token = authHeader.slice(7).trim();
    if (timingSafeEqual(token, expected)) return true;
  }

  const url = new URL(req.url);
  const queryToken = url.searchParams.get('token');
  if (queryToken && timingSafeEqual(queryToken, expected)) return true;

  if (cookieToken && timingSafeEqual(cookieToken, expected)) return true;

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
    return c.json({ error: 'Unknown webhook endpoint', slug }, 404);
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
  const maxBodyBytes =
    Number.parseInt(c.env.MAX_BODY_BYTES ?? '', 10) || DEFAULT_MAX_BODY_BYTES;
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

  const maxEvents = Number.parseInt(c.env.MAX_EVENTS_PER_ENDPOINT ?? '500', 10) || 500;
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
app.get('/api/auth/status', (c) => {
  const mode = getAuthMode(c.req.raw, c.env);
  if (mode === 'misconfigured') {
    return c.json({
      authRequired: true,
      authenticated: false,
      misconfigured: true,
      error: MISCONFIGURED_ERROR,
    });
  }
  const cookieToken = getCookie(c, COOKIE_NAME);
  const authenticated = isAuthorized(c.req.raw, c.env, cookieToken);
  return c.json({ authRequired: mode === 'token', authenticated, misconfigured: false });
});

app.post('/api/auth/login', async (c) => {
  const mode = getAuthMode(c.req.raw, c.env);
  if (mode === 'misconfigured') {
    return c.json({ error: MISCONFIGURED_ERROR }, 503);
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
  setCookie(c, COOKIE_NAME, body.token.trim(), {
    httpOnly: true,
    sameSite: 'Lax',
    secure: isHttps,
    path: '/',
    maxAge: 60 * 60 * 24 * 30,
  });
  return c.json({ ok: true });
});

app.post('/api/auth/logout', (c) => {
  deleteCookie(c, COOKIE_NAME, { path: '/' });
  return c.json({ ok: true });
});

// ---------- Protected API & WebSocket Middleware ----------
app.use('/api/*', async (c, next) => {
  if (c.req.path.startsWith('/api/auth/')) {
    return next();
  }
  if (getAuthMode(c.req.raw, c.env) === 'misconfigured') {
    return c.json({ error: MISCONFIGURED_ERROR }, 503);
  }
  const cookieToken = getCookie(c, COOKIE_NAME);
  if (!isAuthorized(c.req.raw, c.env, cookieToken)) {
    return c.json({ error: 'Unauthorized' }, 401);
  }
  return next();
});

app.use('/ws/*', async (c, next) => {
  if (getAuthMode(c.req.raw, c.env) === 'misconfigured') {
    return c.json({ error: MISCONFIGURED_ERROR }, 503);
  }
  const cookieToken = getCookie(c, COOKIE_NAME);
  if (!isAuthorized(c.req.raw, c.env, cookieToken)) {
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
  return c.json({ ok: true });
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

  await insertReplay(c.env.DB, replay);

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

export { EndpointHub };
export default app;
