import { env } from 'cloudflare:test';
import { describe, expect, it, vi } from 'vitest';
import { api, base64ToBytes, call, createEndpoint, listEvents } from '../helpers';

describe('webhook ingest', () => {
  it('returns the endpoint’s configured response', async () => {
    const slug = await createEndpoint({
      response_status: 202,
      response_headers: { 'content-type': 'text/plain', 'x-custom': 'yes' },
      response_body: 'accepted',
    });
    const res = await call(`/h/${slug}`, { method: 'POST', body: '{}' });
    expect(res.status).toBe(202);
    expect(res.headers.get('x-custom')).toBe('yes');
    expect(res.headers.get('x-hookbox-event-id')).toMatch(/^[0-9a-f-]{36}$/);
    expect(await res.text()).toBe('accepted');
  });

  it('returns 404 for an unknown endpoint, explaining that URLs use the slug', async () => {
    const res = await call('/h/nope-nope', { method: 'POST' });
    expect(res.status).toBe(404);
    const body = (await res.json()) as { error: string; slug: string; hint: string };
    expect(body).toMatchObject({ error: 'Unknown webhook endpoint', slug: 'nope-nope' });
    expect(body.hint).toContain('slug, not its display name');
  });

  it('uses a random slug, not the name, when no slug is given', async () => {
    const { status, json } = await api('/api/endpoints', { method: 'POST', body: { name: 'Monnify' } });
    expect(status).toBe(201);
    expect(json.endpoint.name).toBe('Monnify');
    expect(json.endpoint.id).toMatch(/^[a-z0-9]{10}$/);
    expect((await call('/h/monnify', { method: 'POST' })).status).toBe(404);
    expect((await call(`/h/${json.endpoint.id}`, { method: 'POST' })).status).toBe(200);
  });

  it('stores raw bytes exactly, plus method, subpath, query and headers', async () => {
    const slug = await createEndpoint();
    const bytes = Uint8Array.from({ length: 256 }, (_, i) => i); // every byte value
    await call(`/h/${slug}/stripe/events?env=test&v=1`, {
      method: 'PUT',
      headers: { 'content-type': 'application/octet-stream', 'stripe-signature': 't=1,v1=abc' },
      body: bytes,
    });

    const [event] = await listEvents(slug);
    expect(event.method).toBe('PUT');
    expect(event.path).toBe('/stripe/events');
    expect(event.query).toBe('env=test&v=1');
    expect(event.body_size).toBe(256);
    expect(event.body_truncated).toBe(0);
    expect(Array.from(base64ToBytes(event.body_base64))).toEqual(Array.from(bytes));
    expect(JSON.parse(event.headers)['stripe-signature']).toBe('t=1,v1=abc');
  });

  it('truncates bodies over MAX_BODY_BYTES and flags them', async () => {
    const slug = await createEndpoint();
    const res = await call(`/h/${slug}`, { method: 'POST', body: 'x'.repeat(2000) });
    expect(res.status).toBe(200);

    const [event] = await listEvents(slug);
    expect(event.body_size).toBe(2000); // original size is kept
    expect(event.body_truncated).toBe(1);
    expect(base64ToBytes(event.body_base64).length).toBe(1024); // MAX_BODY_BYTES in vitest.config.ts
  });

  it('keeps only the newest MAX_EVENTS_PER_ENDPOINT events', async () => {
    const slug = await createEndpoint();
    for (let i = 0; i < 5; i++) {
      await call(`/h/${slug}`, { method: 'POST', body: String(i) }, { MAX_EVENTS_PER_ENDPOINT: '3' });
    }
    expect(await listEvents(slug)).toHaveLength(3);
  });

  it('still answers the sender when storing the event fails', async () => {
    const slug = await createEndpoint({ response_status: 201, response_body: 'ok' });
    const failingDb = new Proxy(env.DB, {
      get(target, prop) {
        if (prop === 'prepare') {
          return (sql: string) => {
            if (sql.includes('INSERT INTO events')) throw new Error('D1_ERROR: simulated');
            return target.prepare(sql);
          };
        }
        const value = Reflect.get(target, prop);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
    const errorLog = vi.spyOn(console, 'error').mockImplementation(() => {});

    const res = await call(`/h/${slug}`, { method: 'POST', body: '{}' }, { DB: failingDb });

    expect(res.status).toBe(201);
    expect(await res.text()).toBe('ok');
    expect(res.headers.get('x-hookbox-stored')).toBe('false');
    expect(res.headers.get('x-hookbox-event-id')).toBeNull();
    expect(errorLog).toHaveBeenCalledWith(expect.stringContaining('[ingest] failed to store event'), expect.anything());
    expect(await listEvents(slug)).toHaveLength(0);
    errorLog.mockRestore();
  });
});

describe('endpoint lifecycle', () => {
  it('deleting an endpoint deletes its events', async () => {
    const slug = await createEndpoint();
    await call(`/h/${slug}`, { method: 'POST', body: '{}' });
    const [event] = await listEvents(slug);

    expect((await api(`/api/endpoints/${slug}`, { method: 'DELETE' })).status).toBe(200);
    expect((await api(`/api/events/${event.id}`)).status).toBe(404);
  });

  it('rejects a duplicate slug with 409', async () => {
    const slug = await createEndpoint();
    const { status } = await api('/api/endpoints', { method: 'POST', body: { id: slug } });
    expect(status).toBe(409);
  });
});
