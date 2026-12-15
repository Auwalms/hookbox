import {
  createExecutionContext,
  createScheduledController,
  env,
  waitOnExecutionContext,
} from 'cloudflare:test';
import { describe, expect, it, vi } from 'vitest';
import { insertEvent, insertReplay } from '../../src/db';
import worker, { runRetention } from '../../src/index';
import { DEFAULT_LIMITS, readLimits } from '../../src/limits';
import type { EventRecord } from '../../src/types';
import { api, call, createEndpoint, listEvents } from '../helpers';

const DAY = 24 * 60 * 60 * 1000;
const NOW = new Date('2026-12-15T12:00:00.000Z');

function eventAt(endpointId: string, receivedAt: Date): EventRecord {
  return {
    id: crypto.randomUUID(),
    endpoint_id: endpointId,
    method: 'POST',
    path: '/',
    query: '',
    headers: '{}',
    body_base64: '',
    body_text: '',
    body_size: 0,
    body_truncated: 0,
    content_type: null,
    source_ip: null,
    received_at: receivedAt.toISOString(),
  };
}

describe('readLimits', () => {
  const base = { DB: env.DB, ENDPOINT_HUB: env.ENDPOINT_HUB };

  it('uses free-plan defaults when vars are missing or invalid', () => {
    const expected = { ...DEFAULT_LIMITS };
    expect(readLimits(base)).toEqual(expected);
    expect(
      readLimits({ ...base, MAX_BODY_BYTES: 'lots', MAX_EVENTS_PER_ENDPOINT: '0', EVENT_RETENTION_DAYS: '-1' })
    ).toEqual(expected);
  });

  it('defaults to 256 KB bodies, 200 events, 7 days and a 500 MB limit', () => {
    expect(DEFAULT_LIMITS).toEqual({
      maxBodyBytes: 262_144,
      maxEventsPerEndpoint: 200,
      retentionDays: 7,
      storageLimitBytes: 500_000_000,
    });
  });

  it('reads overrides, and allows 0 to disable retention', () => {
    expect(
      readLimits({
        ...base,
        MAX_BODY_BYTES: '1000',
        MAX_EVENTS_PER_ENDPOINT: '50',
        EVENT_RETENTION_DAYS: '0',
        STORAGE_LIMIT_MB: '5000',
      })
    ).toEqual({ maxBodyBytes: 1000, maxEventsPerEndpoint: 50, retentionDays: 0, storageLimitBytes: 5_000_000_000 });
  });

  it('matches what wrangler.jsonc deploys', () => {
    // vitest.config.ts overrides only MAX_BODY_BYTES; the rest come from wrangler.jsonc.
    const limits = readLimits(env);
    expect(limits.maxEventsPerEndpoint).toBe(DEFAULT_LIMITS.maxEventsPerEndpoint);
    expect(limits.retentionDays).toBe(DEFAULT_LIMITS.retentionDays);
    expect(limits.storageLimitBytes).toBe(DEFAULT_LIMITS.storageLimitBytes);
  });
});

describe('GET /api/storage', () => {
  it('reports the database size and limits', async () => {
    await createEndpoint();
    const { status, json } = await api('/api/storage');
    expect(status).toBe(200);
    expect(json.usedBytes).toBeGreaterThan(0);
    expect(json).toMatchObject({
      maxBodyBytes: 1024, // vitest.config.ts override
      maxEventsPerEndpoint: 200,
      retentionDays: 7,
      storageLimitBytes: 500_000_000,
    });
  });

  it('grows as events are stored', async () => {
    const slug = await createEndpoint();
    const before = (await api('/api/storage')).json.usedBytes;
    for (let i = 0; i < 20; i++) await call(`/h/${slug}`, { method: 'POST', body: 'x'.repeat(1000) });
    const after = (await api('/api/storage')).json.usedBytes;
    expect(after).toBeGreaterThan(before);
  });

  it('requires auth', async () => {
    expect((await call('/api/storage')).status).toBe(401);
  });
});

describe('retention', () => {
  it('deletes events older than EVENT_RETENTION_DAYS, and their replays', async () => {
    const slug = await createEndpoint();
    const old = eventAt(slug, new Date(NOW.getTime() - 8 * DAY));
    const recent = eventAt(slug, new Date(NOW.getTime() - 6 * DAY));
    await insertEvent(env.DB, old, 0);
    await insertEvent(env.DB, recent, 0);
    await insertReplay(env.DB, {
      id: crypto.randomUUID(),
      event_id: old.id,
      target_url: 'http://localhost:3000',
      via: 'server',
      status: 200,
      duration_ms: 1,
      response_headers: '{}',
      response_body: '',
      error: null,
      replayed_at: old.received_at,
    });

    expect(await runRetention(env, NOW)).toBeGreaterThanOrEqual(1);

    expect((await listEvents(slug)).map((e) => e.id)).toEqual([recent.id]);
    const orphaned = await env.DB.prepare('SELECT COUNT(*) AS n FROM replays WHERE event_id = ?')
      .bind(old.id)
      .first<{ n: number }>();
    expect(orphaned?.n).toBe(0);
  });

  it('keeps everything when EVENT_RETENTION_DAYS is 0', async () => {
    const slug = await createEndpoint();
    await insertEvent(env.DB, eventAt(slug, new Date(NOW.getTime() - 365 * DAY)), 0);
    expect(await runRetention({ ...env, EVENT_RETENTION_DAYS: '0' }, NOW)).toBe(0);
    expect(await listEvents(slug)).toHaveLength(1);
  });

  it('runs from the scheduled (cron) handler', async () => {
    const slug = await createEndpoint();
    await insertEvent(env.DB, eventAt(slug, new Date(Date.now() - 30 * DAY)), 0);
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});

    const ctx = createExecutionContext();
    await worker.scheduled(createScheduledController({ cron: '17 3 * * *' }), env, ctx);
    await waitOnExecutionContext(ctx);

    expect(await listEvents(slug)).toHaveLength(0);
    expect(log).toHaveBeenCalledWith(expect.stringMatching(/^\[retention\] deleted \d+ expired event/));
    log.mockRestore();
  });
});
