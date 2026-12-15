import { describe, expect, it } from 'vitest';
import { arrayBufferToBase64, base64ToUint8Array, sanitizeSlug } from '../src/db';
import { buildTargetUrl, sanitizeForwardHeaders } from '../src/forwarding';

describe('slug & base64 helpers', () => {
  it('sanitizes custom endpoint slugs', () => {
    expect(sanitizeSlug('  Stripe Dev! 2026 ')).toBe('stripe-dev-2026');
    expect(sanitizeSlug('my_hook-01')).toBe('my_hook-01');
  });

  it('round-trips raw binary payloads via base64', () => {
    const original = new Uint8Array([0, 1, 2, 127, 128, 254, 255]);
    const b64 = arrayBufferToBase64(original.buffer);
    const decoded = base64ToUint8Array(b64);
    expect(Array.from(decoded)).toEqual(Array.from(original));
  });
});

describe('replay helpers', () => {
  it('strips hop-by-hop and cloudflare internal headers while preserving signatures', () => {
    const cleaned = sanitizeForwardHeaders({
      host: 'hookbox.example.workers.dev',
      'cf-connecting-ip': '1.2.3.4',
      'cf-ray': 'abc123',
      'content-length': '42',
      'content-type': 'application/json',
      'stripe-signature': 't=123,v1=deadbeef',
      'x-hub-signature-256': 'sha256=abcdef',
    });

    expect(cleaned).toEqual({
      'content-type': 'application/json',
      'stripe-signature': 't=123,v1=deadbeef',
      'x-hub-signature-256': 'sha256=abcdef',
    });
  });

  it('builds target URLs with subpath and query parameters', () => {
    expect(
      buildTargetUrl('http://localhost:3000/api', '/webhooks/stripe', 'env=test&v=1', true)
    ).toBe('http://localhost:3000/api/webhooks/stripe?env=test&v=1');

    expect(
      buildTargetUrl('https://demo.trycloudflare.com/hook', '/sub', 'a=1', false)
    ).toBe('https://demo.trycloudflare.com/hook?a=1');
  });
});
