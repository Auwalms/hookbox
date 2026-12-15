import { afterEach, describe, expect, it, vi } from 'vitest';
import { api, call, createEndpoint, listEvents } from '../helpers';

interface Captured {
  url: string;
  method: string;
  headers: Headers;
  body: Uint8Array;
}

/** Stub outbound fetch (the replay target) and record what was sent. */
function stubTarget(status = 200, body = 'target-ok'): Captured[] {
  const captured: Captured[] = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const req = new Request(input as RequestInfo, init);
    captured.push({
      url: req.url,
      method: req.method,
      headers: req.headers,
      body: new Uint8Array(await req.arrayBuffer()),
    });
    return new Response(status === 204 ? null : body, { status });
  });
  return captured;
}

afterEach(() => vi.restoreAllMocks());

async function ingest(slug: string, path: string, init: RequestInit) {
  await call(`/h/${slug}${path}`, init);
  const [event] = await listEvents(slug);
  return event;
}

describe('server replay', () => {
  it('sends the exact raw bytes and signature headers, minus hop-by-hop and Cloudflare headers', async () => {
    const slug = await createEndpoint();
    const bytes = Uint8Array.from({ length: 256 }, (_, i) => 255 - i);
    const event = await ingest(slug, '/hooks?x=1', {
      method: 'POST',
      headers: {
        'content-type': 'application/octet-stream',
        'stripe-signature': 't=1,v1=deadbeef',
        'cf-connecting-ip': '203.0.113.9',
      },
      body: bytes,
    });
    const captured = stubTarget(201);

    const { status, json } = await api(`/api/events/${event.id}/replay`, {
      method: 'POST',
      body: { targetUrl: 'https://target.test/base' },
    });

    expect(status).toBe(200);
    expect(json.replay).toMatchObject({ via: 'server', status: 201, response_body: 'target-ok', error: null });
    expect(captured).toHaveLength(1);
    const sent = captured[0];
    expect(sent.url).toBe('https://target.test/base/hooks?x=1');
    expect(sent.method).toBe('POST');
    expect(Array.from(sent.body)).toEqual(Array.from(bytes));
    expect(sent.headers.get('stripe-signature')).toBe('t=1,v1=deadbeef');
    expect(sent.headers.get('cf-connecting-ip')).toBeNull();
    expect(sent.headers.get('host')).not.toBe('hookbox.test');
  });

  it('records the replay in the event’s history', async () => {
    const slug = await createEndpoint();
    const event = await ingest(slug, '', { method: 'POST', body: '{}' });
    stubTarget(204, '');
    await api(`/api/events/${event.id}/replay`, { method: 'POST', body: { targetUrl: 'https://target.test' } });

    const { json } = await api(`/api/events/${event.id}`);
    expect(json.replays).toHaveLength(1);
    expect(json.replays[0]).toMatchObject({ status: 204, via: 'server' });
  });

  it('records a network error instead of failing the request', async () => {
    const slug = await createEndpoint();
    const event = await ingest(slug, '', { method: 'POST', body: '{}' });
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('connect ECONNREFUSED'));

    const { status, json } = await api(`/api/events/${event.id}/replay`, {
      method: 'POST',
      body: { targetUrl: 'https://target.test' },
    });
    expect(status).toBe(200);
    expect(json.replay).toMatchObject({ status: null, error: 'connect ECONNREFUSED' });
  });

  it('replays an edited body when asked to', async () => {
    const slug = await createEndpoint();
    const event = await ingest(slug, '', { method: 'POST', body: '{"a":1}' });
    const captured = stubTarget();
    await api(`/api/events/${event.id}/replay`, {
      method: 'POST',
      body: { targetUrl: 'https://target.test', useRawBody: false, bodyText: '{"a":2}' },
    });
    expect(new TextDecoder().decode(captured[0].body)).toBe('{"a":2}');
  });

  it('requires a valid targetUrl', async () => {
    const slug = await createEndpoint();
    const event = await ingest(slug, '', { method: 'POST', body: '{}' });
    const missing = await api(`/api/events/${event.id}/replay`, { method: 'POST', body: {} });
    expect(missing.status).toBe(400);
    const invalid = await api(`/api/events/${event.id}/replay`, { method: 'POST', body: { targetUrl: 'not a url' } });
    expect(invalid.status).toBe(400);
  });
});

describe('truncated events', () => {
  it('refuse raw replay with 422 and send nothing', async () => {
    const slug = await createEndpoint();
    const event = await ingest(slug, '', { method: 'POST', body: 'x'.repeat(2000) });
    const captured = stubTarget();

    const { status, json } = await api(`/api/events/${event.id}/replay`, {
      method: 'POST',
      body: { targetUrl: 'https://target.test' },
    });
    expect(status).toBe(422);
    expect(json.error).toContain('MAX_BODY_BYTES');
    expect(captured).toHaveLength(0);
  });

  it('can still be replayed with an edited body', async () => {
    const slug = await createEndpoint();
    const event = await ingest(slug, '', { method: 'POST', body: 'x'.repeat(2000) });
    const captured = stubTarget();

    const { status } = await api(`/api/events/${event.id}/replay`, {
      method: 'POST',
      body: { targetUrl: 'https://target.test', useRawBody: false, bodyText: 'small' },
    });
    expect(status).toBe(200);
    expect(new TextDecoder().decode(captured[0].body)).toBe('small');
  });
});
