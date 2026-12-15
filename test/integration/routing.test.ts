// Route matching that the app depends on. Hono 5 changed its wildcard rules
// ("a segment that is only * matches one non-empty segment"), so these pin
// down the behaviour Hookbox needs whatever the router version.
import { describe, expect, it } from 'vitest';
import { AUTH, call, createEndpoint, listEvents } from '../helpers';

describe('routing', () => {
  it('/h/:slug accepts the bare URL, a trailing slash, and subpaths of any depth', async () => {
    const slug = await createEndpoint();
    const paths = ['', '/', '/x', '/x/y', '/a/b/c/d.json'];
    for (const p of paths) {
      const res = await call(`/h/${slug}${p}?q=${encodeURIComponent(p)}`, { method: 'POST', body: p || 'root' });
      expect(res.status, `POST /h/${slug}${p}`).toBe(200);
    }
    const stored = (await listEvents(slug)).map((e) => e.path).sort();
    expect(stored).toEqual(['/', '/', '/a/b/c/d.json', '/x', '/x/y']);
  });

  it.each([
    ['GET', '/api/endpoints'],
    ['GET', '/api/endpoints/some-slug'],
    ['GET', '/api/endpoints/some-slug/events'],
    ['GET', '/api/events/some-id'],
    ['GET', '/api/events/some-id/curl'],
    ['POST', '/api/events/some-id/replay'],
    ['DELETE', '/api/endpoints/some-slug'],
    ['GET', '/api/storage'],
  ])('the /api/* auth middleware covers %s %s', async (method, path) => {
    expect((await call(path, { method })).status).toBe(401);
    expect((await call(path, { method, headers: AUTH })).status).not.toBe(401);
  });

  it('the dashboard page has an inline favicon, so browsers need no /favicon.ico request', async () => {
    const html = await (await call('/')).text();
    expect(html).toMatch(/<link rel="icon" type="image\/svg\+xml" href="data:image\/svg\+xml,%3Csvg/);
  });

  it('the /ws/* auth check covers the socket route', async () => {
    const slug = await createEndpoint();
    const res = await call(`/ws/${slug}?role=ui`, { headers: { Upgrade: 'websocket' } });
    expect(res.status).toBe(401);
  });
});
