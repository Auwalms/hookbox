// Runs the exact export code the dashboard inlines.
import { describe, expect, it } from 'vitest';
import { EVENT_EXPORT_JS } from '../../src/export';

const HookboxExport = new Function(`${EVENT_EXPORT_JS}; return HookboxExport;`)() as {
  buildExport(endpoint: object, events: object[], filters?: object, now?: number): any;
  fileName(endpoint: object, now?: number): string;
};

const b64 = (b: string | Buffer) => Buffer.from(b).toString('base64');
const NOW = Date.parse('2026-12-15T12:00:00Z');
const endpoint = { id: 'stripe-test', name: 'Stripe test' };

function row(id: string, receivedAt: string, body: string | Buffer, extra: object = {}) {
  return {
    id,
    endpoint_id: 'stripe-test',
    method: 'POST',
    path: '/hook',
    query: 'a=1',
    headers: JSON.stringify({ 'content-type': 'application/json', 'stripe-signature': 't=1,v1=ab' }),
    body_base64: b64(body),
    body_text: String(body).slice(0, 3), // the stored preview is cut off; export must not use it
    body_size: Buffer.byteLength(body),
    body_truncated: 0,
    content_type: 'application/json',
    source_ip: '203.0.113.9',
    received_at: receivedAt,
    ...extra,
  };
}

describe('event export (the code the dashboard runs)', () => {
  it('exports oldest first, with exact bytes, full text, parsed JSON and header objects', () => {
    const json = '{"id":"evt_1","note":"naïve ✓"}';
    const out = HookboxExport.buildExport(
      endpoint,
      [row('b', '2026-12-15T11:00:00Z', 'plain text'), row('a', '2026-12-15T10:00:00Z', json)],
      { method: '', search: '' },
      NOW
    );
    expect(out).toMatchObject({
      format: 'hookbox-events',
      version: 1,
      exported_at: '2026-12-15T12:00:00.000Z',
      endpoint: { slug: 'stripe-test', name: 'Stripe test' },
      filters: {},
      count: 2,
    });
    expect(out.events.map((e: any) => e.id)).toEqual(['a', 'b']);
    expect(out.events[0]).toMatchObject({
      body_text: json,
      body_json: { id: 'evt_1', note: 'naïve ✓' },
      body_base64: b64(json),
      headers: { 'stripe-signature': 't=1,v1=ab' },
      body_truncated: false,
      query: 'a=1',
    });
    expect(out.events[1].body_text).toBe('plain text');
    expect(out.events[1]).not.toHaveProperty('body_json');
    expect(out.events[0]).not.toHaveProperty('source_ip');
    expect(out.events[0]).not.toHaveProperty('endpoint_id');
  });

  it('keeps binary bodies only as base64, and flags truncated ones', () => {
    const bytes = Buffer.from([0xff, 0x00, 0xfe]);
    const out = HookboxExport.buildExport(endpoint, [row('x', '2026-12-15T10:00:00Z', bytes, { body_truncated: 1 })], {}, NOW);
    expect(out.events[0]).toMatchObject({ body_text: null, body_base64: bytes.toString('base64'), body_truncated: true });
    expect(Buffer.from(out.events[0].body_base64, 'base64')).toEqual(bytes);
  });

  it('records the filters it was exported with, and handles an empty list', () => {
    const out = HookboxExport.buildExport(endpoint, [], { method: 'POST', search: 'evt_' }, NOW);
    expect(out).toMatchObject({ count: 0, events: [], filters: { method: 'POST', search: 'evt_' } });
  });

  it('names the file after the slug and date, with unsafe characters replaced', () => {
    expect(HookboxExport.fileName(endpoint, NOW)).toBe('hookbox-stripe-test-2026-12-15.json');
    expect(HookboxExport.fileName({ id: '../x y' }, NOW)).toBe('hookbox-___x_y-2026-12-15.json');
  });

  it('can be inlined into a template literal', () => {
    expect(EVENT_EXPORT_JS).not.toContain('`');
    expect(EVENT_EXPORT_JS).not.toContain('${');
  });
});
