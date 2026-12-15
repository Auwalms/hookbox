// The event list's filters (also used by Export), Clear Events, and endpoint
// slug validation: dashboard features the coverage report showed untested.
import { describe, expect, it } from 'vitest';
import { api, call, createEndpoint, listEvents } from '../helpers';

async function send(slug: string, method: string, path: string, init: { body?: string; headers?: Record<string, string> } = {}) {
  const res = await call(`/h/${slug}${path}`, { method, ...init });
  expect(res.status).toBe(200);
}

const paths = async (slug: string, query: string) => {
  const { status, json } = await api(`/api/endpoints/${slug}/events${query}`);
  expect(status).toBe(200);
  return (json.events as { path: string }[]).map((e) => e.path).sort();
};

describe('event list filters', () => {
  it('filters by method, case-insensitively', async () => {
    const slug = await createEndpoint();
    await send(slug, 'POST', '/a', { body: 'x' });
    await send(slug, 'PUT', '/b', { body: 'x' });
    await send(slug, 'GET', '/c');
    expect(await paths(slug, '?method=post')).toEqual(['/a']);
    expect(await paths(slug, '?method=GET')).toEqual(['/c']);
  });

  it('searches the path, query, headers and body text', async () => {
    const slug = await createEndpoint();
    await send(slug, 'POST', '/orders/created', { body: '{}' });
    await send(slug, 'POST', '/x?ref=INV-77', { body: '{}' });
    await send(slug, 'POST', '/y', { body: '{}', headers: { 'x-provider': 'monnify' } });
    await send(slug, 'POST', '/z', { body: '{"transactionReference":"MNFY-123"}' });
    await send(slug, 'POST', '/unrelated', { body: '{}' });

    expect(await paths(slug, '?search=orders')).toEqual(['/orders/created']);
    expect(await paths(slug, '?search=INV-77')).toEqual(['/x']);
    expect(await paths(slug, '?search=monnify')).toEqual(['/y']);
    expect(await paths(slug, '?search=MNFY-123')).toEqual(['/z']);
    expect(await paths(slug, '?search=nothing-matches')).toEqual([]);
  });

  it('combines method and search, and honours limit', async () => {
    const slug = await createEndpoint();
    await send(slug, 'POST', '/pay/1', { body: 'x' });
    await send(slug, 'PUT', '/pay/2', { body: 'x' });
    await send(slug, 'POST', '/pay/3', { body: 'x' });
    expect(await paths(slug, '?method=POST&search=pay')).toEqual(['/pay/1', '/pay/3']);
    expect((await paths(slug, '?limit=1'))).toHaveLength(1);
  });

  it('treats search text literally, not as SQL', async () => {
    const slug = await createEndpoint();
    await send(slug, 'POST', '/a', { body: 'x' });
    expect(await paths(slug, `?search=${encodeURIComponent("' OR 1=1 --")}`)).toEqual([]);
  });

  it('returns 404 for an unknown endpoint', async () => {
    expect((await api('/api/endpoints/no-such-endpoint/events')).status).toBe(404);
  });
});

describe('Clear Events', () => {
  it("deletes only that endpoint's events and reports how many", async () => {
    const cleared = await createEndpoint();
    const kept = await createEndpoint();
    await send(cleared, 'POST', '/1', { body: 'x' });
    await send(cleared, 'POST', '/2', { body: 'x' });
    await send(kept, 'POST', '/3', { body: 'x' });

    const { status, json } = await api(`/api/endpoints/${cleared}/events`, { method: 'DELETE' });
    expect(status).toBe(200);
    expect(json).toEqual({ ok: true, deleted: 2 });
    expect(await listEvents(cleared)).toEqual([]);
    expect(await listEvents(kept)).toHaveLength(1);
  });

  it('requires the admin token', async () => {
    const slug = await createEndpoint();
    expect((await call(`/api/endpoints/${slug}/events`, { method: 'DELETE' })).status).toBe(401);
  });
});

describe('endpoint slugs', () => {
  it('rejects a custom slug with no usable characters', async () => {
    const { status, json } = await api('/api/endpoints', { method: 'POST', body: { name: 'Bad', id: '!!!' } });
    expect(status).toBe(400);
    expect(json.error).toBe('Invalid endpoint slug');
  });
});
