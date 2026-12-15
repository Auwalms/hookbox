import { describe, expect, it } from 'vitest';
import { ENDPOINT_DELETED_CLOSE_CODE } from '../../src/types';
import { api, call, connectSocket, createEndpoint, eventually, listEvents, sleep } from '../helpers';

const TUNNEL_A = 'https://first-tunnel.trycloudflare.com';
const TUNNEL_B = 'https://second-tunnel.trycloudflare.com';

const relay = (clientId: string, tunnelUrl?: string) => ({
  role: 'relay',
  clientId,
  target: 'http://localhost:3000',
  ...(tunnelUrl ? { tunnelUrl } : {}),
});

async function storedTunnel(slug: string): Promise<string | null> {
  const { json } = await api(`/api/endpoints/${slug}`);
  return json.endpoint.tunnel_url;
}

/** Wait until the stored tunnel URL equals `expected`. */
const tunnelBecomes = (slug: string, expected: string | null) =>
  eventually(async () => (await storedTunnel(slug)) === expected);

describe('tunnel URL lifecycle', () => {
  it('a relay’s tunnel URL is stored, then cleared when the relay disconnects', async () => {
    const slug = await createEndpoint();
    const ui = await connectSocket(slug, { role: 'ui' });
    const r = await connectSocket(slug, relay('r', TUNNEL_A));

    expect(await storedTunnel(slug)).toBe(TUNNEL_A);
    expect(await ui.next((m) => m.type === 'endpoint:tunnel')).toEqual({ type: 'endpoint:tunnel', tunnelUrl: TUNNEL_A });

    r.ws.close();
    await tunnelBecomes(slug, null);
    expect(await ui.next((m) => m.type === 'endpoint:tunnel' && m.tunnelUrl === null)).toBeTruthy();
    ui.ws.close();
  });

  it('a tunnel URL sent after connecting (relay:tunnel_update) is released the same way', async () => {
    const slug = await createEndpoint();
    const r = await connectSocket(slug, relay('r'));
    r.ws.send(JSON.stringify({ type: 'relay:tunnel_update', tunnelUrl: TUNNEL_A }));
    await tunnelBecomes(slug, TUNNEL_A);

    r.ws.close();
    await tunnelBecomes(slug, null);
  });

  it('leaves a tunnel URL set by hand in the endpoint settings alone', async () => {
    const slug = await createEndpoint();
    const r = await connectSocket(slug, relay('r', TUNNEL_A));
    await api(`/api/endpoints/${slug}`, { method: 'PATCH', body: { tunnel_url: 'https://my-named-tunnel.example.com' } });

    r.ws.close();
    await sleep(150); // give the hub time to (not) act
    expect(await storedTunnel(slug)).toBe('https://my-named-tunnel.example.com');
  });

  it('hands over to another connected relay’s tunnel', async () => {
    const slug = await createEndpoint();
    const a = await connectSocket(slug, relay('a', TUNNEL_A));
    const b = await connectSocket(slug, relay('b', TUNNEL_B));
    expect(await storedTunnel(slug)).toBe(TUNNEL_B); // the latest relay's tunnel wins

    b.ws.close();
    await tunnelBecomes(slug, TUNNEL_A);
    a.ws.close();
    await tunnelBecomes(slug, null);
  });

  it('a relay without a tunnel does not clear another relay’s URL', async () => {
    const slug = await createEndpoint();
    const withTunnel = await connectSocket(slug, relay('t', TUNNEL_A));
    const plain = await connectSocket(slug, relay('p'));

    plain.ws.close();
    await sleep(150);
    expect(await storedTunnel(slug)).toBe(TUNNEL_A);
    withTunnel.ws.close();
  });
});

describe('deleting an endpoint', () => {
  it('closes its dashboards and relays with the "endpoint deleted" code', async () => {
    const slug = await createEndpoint();
    const ui = await connectSocket(slug, { role: 'ui' });
    const r = await connectSocket(slug, relay('r'));

    expect((await api(`/api/endpoints/${slug}`, { method: 'DELETE' })).status).toBe(200);

    expect(await ui.closed).toBe(ENDPOINT_DELETED_CLOSE_CODE);
    expect(await r.closed).toBe(ENDPOINT_DELETED_CLOSE_CODE);
  });

  it('fails an in-flight relay replay immediately instead of waiting 25s', async () => {
    const slug = await createEndpoint();
    const r = await connectSocket(slug, relay('r'));
    await call(`/h/${slug}`, { method: 'POST', body: '{}' });
    const [event] = await listEvents(slug);

    const started = Date.now();
    const pending = api(`/api/events/${event.id}/replay`, {
      method: 'POST',
      body: { targetUrl: 'http://localhost:3000', via: 'relay' },
    });
    await r.next((m) => m.type === 'replay:request'); // relay got it, never answers
    await api(`/api/endpoints/${slug}`, { method: 'DELETE' });

    const { status, json } = await pending;
    // A clear 410 with the replay's outcome, not a bare 500.
    expect(status).toBe(410);
    expect(json.error).toContain('deleted while it was being replayed');
    expect(json.replay.error).toContain('Endpoint deleted');
    expect(Date.now() - started).toBeLessThan(5000);
  });

  it('ignores a relay forward result for an event deleted meanwhile', async () => {
    const slug = await createEndpoint();
    const ui = await connectSocket(slug, { role: 'ui' });
    const r = await connectSocket(slug, relay('r'));
    await call(`/h/${slug}`, { method: 'POST', body: '{}' });
    const { event } = await r.next((m) => m.type === 'event:new');
    await api(`/api/events/${event.id}`, { method: 'DELETE' });

    r.ws.send(
      JSON.stringify({
        type: 'relay:forward_result',
        eventId: event.id,
        targetUrl: 'http://localhost:3000/',
        status: 200,
        durationMs: 1,
        responseHeaders: {},
        responseBody: '',
        error: null,
      })
    );

    // The hub stays healthy: no broadcast for the orphan, and it still works.
    await sleep(100);
    await expect(ui.next((m) => m.type === 'replay:result', 100)).rejects.toThrow();
    r.ws.send('ping');
    for (let i = 0; i < 50 && !r.raw.includes('pong'); i++) await sleep(10);
    expect(r.raw).toContain('pong');
    ui.ws.close();
    r.ws.close();
  });

  it('only affects the deleted endpoint', async () => {
    const keep = await createEndpoint();
    const drop = await createEndpoint();
    const kept = await connectSocket(keep, { role: 'ui' });
    await api(`/api/endpoints/${drop}`, { method: 'DELETE' });

    await call(`/h/${keep}`, { method: 'POST', body: '{}' });
    expect(await kept.next((m) => m.type === 'event:new')).toBeTruthy();
    kept.ws.close();
  });
});
