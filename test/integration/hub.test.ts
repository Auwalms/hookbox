import { describe, expect, it } from 'vitest';
import { api, call, connectSocket, createEndpoint, listEvents, sleep } from '../helpers';

const relay = (clientId: string, extra: Record<string, string> = {}) => ({
  role: 'relay',
  clientId,
  target: 'http://localhost:3000',
  ...extra,
});

describe('live dashboard', () => {
  it('pushes new events to connected dashboards', async () => {
    const slug = await createEndpoint();
    const ui = await connectSocket(slug, { role: 'ui' });
    await ui.next((m) => m.type === 'relay:status'); // sent on connect

    await call(`/h/${slug}/live`, { method: 'POST', body: '{"n":1}' });

    const msg = await ui.next((m) => m.type === 'event:new');
    expect(msg.event.path).toBe('/live');
    expect(msg.event.body_text).toBe('{"n":1}');
    ui.ws.close();
  });

  it('rejects WebSocket connections without credentials', async () => {
    const slug = await createEndpoint();
    const res = await call(`/ws/${slug}?role=ui`, { headers: { Upgrade: 'websocket' } });
    expect(res.status).toBe(401);
  });

  it('returns 404 for a WebSocket to an unknown endpoint', async () => {
    const res = await call('/ws/nope-nope?role=ui', {
      headers: { Upgrade: 'websocket', Authorization: 'Bearer test-token-0123456789-abcdefghij' },
    });
    expect(res.status).toBe(404);
  });
});

describe('relay forwarding', () => {
  it('only the most recently connected relay forwards; others just log', async () => {
    const slug = await createEndpoint();
    const older = await connectSocket(slug, relay('older'));
    await sleep(5); // distinct connectedAt timestamps
    const newer = await connectSocket(slug, relay('newer'));

    await call(`/h/${slug}`, { method: 'POST', body: '{}' });

    expect((await older.next((m) => m.type === 'event:new')).forward).toBe(false);
    expect((await newer.next((m) => m.type === 'event:new')).forward).toBe(true);
    older.ws.close();
    newer.ws.close();
  });

  it('skips relays with auto-forward off when choosing the forwarder', async () => {
    const slug = await createEndpoint();
    const forwarding = await connectSocket(slug, relay('fwd'));
    await sleep(5);
    const manual = await connectSocket(slug, relay('manual', { autoForward: 'false' }));

    await call(`/h/${slug}`, { method: 'POST', body: '{}' });

    expect((await forwarding.next((m) => m.type === 'event:new')).forward).toBe(true);
    expect((await manual.next((m) => m.type === 'event:new')).forward).toBe(false);
    forwarding.ws.close();
    manual.ws.close();
  });

  it('reports which relay is forwarding in the status', async () => {
    const slug = await createEndpoint();
    const a = await connectSocket(slug, relay('a'));
    await sleep(5);
    const b = await connectSocket(slug, relay('b'));

    const { json } = await api(`/api/endpoints/${slug}`);
    const byId = Object.fromEntries(json.relayStatus.relays.map((r: any) => [r.clientId, r.forwarding]));
    expect(byId).toEqual({ a: false, b: true });
    a.ws.close();
    b.ws.close();
  });

  it('hands forwarding to the remaining relay when the forwarder disconnects', async () => {
    const slug = await createEndpoint();
    const a = await connectSocket(slug, relay('a'));
    await sleep(5);
    const b = await connectSocket(slug, relay('b'));
    b.ws.close();
    await sleep(50);

    await call(`/h/${slug}`, { method: 'POST', body: '{}' });
    expect((await a.next((m) => m.type === 'event:new')).forward).toBe(true);
    a.ws.close();
  });

  it('stores forward results and pushes them to dashboards', async () => {
    const slug = await createEndpoint();
    const ui = await connectSocket(slug, { role: 'ui' });
    const r = await connectSocket(slug, relay('r'));
    await call(`/h/${slug}`, { method: 'POST', body: '{}' });
    const { event } = await r.next((m) => m.type === 'event:new');

    r.ws.send(
      JSON.stringify({
        type: 'relay:forward_result',
        eventId: event.id,
        targetUrl: 'http://localhost:3000/',
        status: 200,
        durationMs: 12,
        responseHeaders: {},
        responseBody: 'ok',
        error: null,
      })
    );

    const pushed = await ui.next((m) => m.type === 'replay:result');
    expect(pushed.replay).toMatchObject({ event_id: event.id, via: 'relay', status: 200 });
    const { json } = await api(`/api/events/${event.id}`);
    expect(json.replays[0]).toMatchObject({ via: 'relay', status: 200, response_body: 'ok' });
    ui.ws.close();
    r.ws.close();
  });
});

describe('relay replay', () => {
  it('round-trips a dashboard replay through the relay', async () => {
    const slug = await createEndpoint();
    const r = await connectSocket(slug, relay('r'));
    await call(`/h/${slug}/hooks`, { method: 'POST', body: '{"a":1}' });
    const [event] = await listEvents(slug);

    const pending = api(`/api/events/${event.id}/replay`, {
      method: 'POST',
      body: { targetUrl: 'http://localhost:3000', via: 'relay' },
    });

    const req = await r.next((m) => m.type === 'replay:request');
    expect(req.targetUrl).toBe('http://localhost:3000/hooks');
    expect(atob(req.bodyBase64)).toBe('{"a":1}');
    r.ws.send(
      JSON.stringify({
        type: 'replay:response',
        replayId: req.replayId,
        status: 202,
        durationMs: 5,
        responseHeaders: {},
        responseBody: 'from-localhost',
        error: null,
      })
    );

    const { status, json } = await pending;
    expect(status).toBe(200);
    expect(json.replay).toMatchObject({ via: 'relay', status: 202, response_body: 'from-localhost' });
    r.ws.close();
  });

  it('returns 503 when no relay is connected', async () => {
    const slug = await createEndpoint();
    await call(`/h/${slug}`, { method: 'POST', body: '{}' });
    const [event] = await listEvents(slug);

    const { status, json } = await api(`/api/events/${event.id}/replay`, {
      method: 'POST',
      body: { targetUrl: 'http://localhost:3000', via: 'relay' },
    });
    expect(status).toBe(503);
    expect(json.error).toContain('No CLI relay');
  });
});

describe('keep-alive', () => {
  it('answers a bare "ping" with "pong" from the runtime (hub stays asleep)', async () => {
    const slug = await createEndpoint();
    const r = await connectSocket(slug, relay('r'));
    r.ws.send('ping');
    for (let i = 0; i < 100 && !r.raw.includes('pong'); i++) await sleep(10);
    // The hub's own handler only ever replies in JSON, so a bare "pong"
    // can only come from setWebSocketAutoResponse.
    expect(r.raw).toContain('pong');
    r.ws.close();
  });

  it('still answers legacy JSON pings', async () => {
    const slug = await createEndpoint();
    const r = await connectSocket(slug, relay('r'));
    r.ws.send(JSON.stringify({ type: 'ping', ts: 42 }));
    expect(await r.next((m) => m.type === 'pong')).toEqual({ type: 'pong', ts: 42 });
    r.ws.close();
  });
});
