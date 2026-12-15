import { describe, expect, it } from 'vitest';
import { AUTH, call, createEndpoint, listEvents } from '../helpers';

async function ingest(slug: string, path: string, init: RequestInit) {
  await call(`/h/${slug}${path}`, init);
  const [event] = await listEvents(slug);
  return event;
}

const curl = (id: string, query = '', headers: Record<string, string> = AUTH) =>
  call(`/api/events/${id}/curl${query}`, { headers });

describe('GET /api/events/:id/curl', () => {
  it('builds the command against the target, with the subpath, query and signature headers', async () => {
    const slug = await createEndpoint();
    const event = await ingest(slug, '/stripe?x=1', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'stripe-signature': 't=1,v1=ab', 'cf-connecting-ip': '203.0.113.9' },
      body: '{"id":"evt_1"}',
    });

    const res = await curl(event.id, '?target=' + encodeURIComponent('http://localhost:4000/api'));
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toMatch(/^text\/plain/);
    const text = await res.text();
    expect(text).toContain(`'http://localhost:4000/api/stripe?x=1'`);
    expect(text).toContain(`-H 'stripe-signature: t=1,v1=ab'`);
    expect(text).toContain(`--data-raw '{"id":"evt_1"}'`);
    expect(text).not.toContain('cf-connecting-ip');
  });

  it('defaults to localhost:3000 and can leave the subpath off', async () => {
    const slug = await createEndpoint();
    const event = await ingest(slug, '/deep/path', { method: 'POST', body: 'x' });
    expect(await (await curl(event.id)).text()).toContain(`'http://localhost:3000/deep/path'`);
    expect(await (await curl(event.id, '?appendSubpath=false')).text()).toContain(`'http://localhost:3000/'`);
  });

  it('warns when the stored body was truncated', async () => {
    const slug = await createEndpoint();
    // vitest.config.ts sets MAX_BODY_BYTES to 1024.
    const event = await ingest(slug, '', { method: 'POST', body: 'a'.repeat(5000) });
    expect(await (await curl(event.id)).text()).toMatch(/^# Warning: this body was 5000 bytes/);
  });

  it('rejects a non-http target, an unknown event and a missing token', async () => {
    const slug = await createEndpoint();
    const event = await ingest(slug, '', { method: 'POST', body: 'x' });
    expect((await curl(event.id, '?target=' + encodeURIComponent('file:///etc/passwd'))).status).toBe(400);
    expect((await curl('no-such-event')).status).toBe(404);
    expect((await curl(event.id, '', {})).status).toBe(401);
  });
});
