// Runs the exact verifier string the dashboard inlines, against signatures
// computed independently with node:crypto the way each provider documents.
import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { SIGNATURE_VERIFIER_JS } from '../../src/signatures';

const verifier = new Function(`${SIGNATURE_VERIFIER_JS}; return HookboxSignatures;`)() as {
  PROVIDERS: { id: string }[];
  detectProvider(headers: Record<string, string>): string;
  signatureHeaderCandidates(headers: Record<string, string>): string[];
  verifySignature(opts: Record<string, unknown>): Promise<{
    status: string;
    message: string;
    expected?: string;
    signedAt?: string;
    staleForReplay?: boolean;
  }>;
};

const BODY = '{"id":"evt_1","amount":5000,"note":"naïve ✓"}';
const b64 = (s: string | Buffer) => Buffer.from(s).toString('base64');
const mac = (alg: 'sha256' | 'sha512', key: string | Buffer, data: string) => createHmac(alg, key).update(data);
const NOW = Date.parse('2026-12-15T12:00:00Z');
const nowSec = NOW / 1000;

function verify(provider: string, secret: string, headers: Record<string, string>, extra: Record<string, unknown> = {}) {
  return verifier.verifySignature({ provider, secret, headers, bodyBase64: b64(BODY), now: NOW, ...extra });
}

/** Each case: a correctly signed event, verified with the right and a wrong secret. */
const cases: [string, string, () => Record<string, string>][] = [
  ['stripe', 'whsec_test123', () => ({ 'Stripe-Signature': `t=${nowSec},v1=${mac('sha256', 'whsec_test123', `${nowSec}.${BODY}`).digest('hex')},v0=ignored` })],
  ['github', 'gh-secret', () => ({ 'x-hub-signature-256': 'sha256=' + mac('sha256', 'gh-secret', BODY).digest('hex') })],
  ['shopify', 'shpss_abc', () => ({ 'x-shopify-hmac-sha256': mac('sha256', 'shpss_abc', BODY).digest('base64') })],
  ['slack', 'slack-signing', () => ({
    'x-slack-request-timestamp': String(nowSec),
    'x-slack-signature': 'v0=' + mac('sha256', 'slack-signing', `v0:${nowSec}:${BODY}`).digest('hex'),
  })],
  ['paystack', 'sk_test_xyz', () => ({ 'x-paystack-signature': mac('sha512', 'sk_test_xyz', BODY).digest('hex') })],
  ['monnify', 'MONNIFYSECRET', () => ({ 'monnify-signature': mac('sha512', 'MONNIFYSECRET', BODY).digest('hex') })],
];

describe('signature verifier (the code the dashboard runs)', () => {
  it.each(cases)('%s: matches with the right secret, not with a wrong one', async (provider, secret, headers) => {
    expect(verifier.detectProvider(headers())).toBe(provider);
    expect((await verify(provider, secret, headers())).status).toBe('match');
    const wrong = await verify(provider, secret + 'x', headers());
    expect(wrong.status).toBe('mismatch');
    expect(wrong.message).toMatch(/^No match\. /);
  });

  it.each(cases)('%s: a changed body no longer matches', async (provider, secret, headers) => {
    const res = await verify(provider, secret, headers(), { bodyBase64: b64(BODY.replace('5000', '9000')) });
    expect(res.status).toBe('mismatch');
  });

  describe('Standard Webhooks / Svix', () => {
    const keyBytes = Buffer.from('MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw');
    const secret = 'whsec_' + keyBytes.toString('base64');
    const signed = (prefix: string) => {
      const sig = mac('sha256', keyBytes, `msg_1.${nowSec}.${BODY}`).digest('base64');
      return {
        [`${prefix}-id`]: 'msg_1',
        [`${prefix}-timestamp`]: String(nowSec),
        [`${prefix}-signature`]: `v1,bm90LXRoaXMtb25l v1,${sig}`,
      };
    };

    it.each(['webhook', 'svix'])('matches any of the space-separated signatures (%s- headers)', async (prefix) => {
      expect(verifier.detectProvider(signed(prefix))).toBe('standard');
      expect((await verify('standard', secret, signed(prefix))).status).toBe('match');
      expect((await verify('standard', 'whsec_' + b64('other-key'), signed(prefix))).status).toBe('mismatch');
    });

    it('needs the id and timestamp headers', async () => {
      const { 'webhook-id': _drop, ...rest } = signed('webhook');
      expect((await verify('standard', secret, rest)).message).toMatch(/needs webhook-id and webhook-timestamp/);
    });
  });

  describe('generic HMAC', () => {
    it('finds the signature as hex or base64, with or without a prefix, for SHA-256 and SHA-512', async () => {
      const opts = (header: string, genericHash: string) => ({ genericHeader: header, genericHash });
      const h = {
        'x-sig-hex': 'sha256=' + mac('sha256', 'k', BODY).digest('hex').toUpperCase(),
        'x-sig-b64': mac('sha512', 'k', BODY).digest('base64'),
      };
      expect((await verify('generic', 'k', h, opts('x-sig-hex', 'SHA-256'))).status).toBe('match');
      expect((await verify('generic', 'k', h, opts('x-sig-b64', 'SHA-512'))).status).toBe('match');
      expect((await verify('generic', 'k', h, opts('x-sig-b64', 'SHA-256'))).status).toBe('mismatch');
      expect((await verify('generic', 'k', h, opts('', 'SHA-256'))).status).toBe('missing');
    });

    it('suggests headers that look like signatures', () => {
      expect(verifier.signatureHeaderCandidates({ 'content-type': 'x', 'X-Signature': 'a', 'x-hmac': 'b', 'verif-hash': 'c' })).toEqual([
        'X-Signature',
        'x-hmac',
        'verif-hash',
      ]);
      expect(verifier.detectProvider({ 'content-type': 'application/json' })).toBe('generic');
    });
  });

  it('flags old timestamps, which provider SDKs reject on replay', async () => {
    const old = nowSec - 3600;
    const headers = { 'stripe-signature': `t=${old},v1=${mac('sha256', 's', `${old}.${BODY}`).digest('hex')}` };
    const res = await verify('stripe', 's', headers);
    expect(res).toMatchObject({ status: 'match', staleForReplay: true, signedAt: '2026-12-15T11:00:00.000Z' });
    const fresh = await verify(...(cases[0].slice(0, 2) as [string, string]), cases[0][2]());
    expect(fresh.staleForReplay).toBe(false);
  });

  it('explains a missing header, a missing secret and a truncated body', async () => {
    expect((await verify('github', 's', {})).message).toBe('This event has no x-hub-signature-256 header.');
    // Monnify's sandbox sends no signature at all; say so rather than look like data loss.
    const sandbox = await verify('monnify', 's', { 'content-type': 'application/json' });
    expect(sandbox).toMatchObject({ status: 'missing' });
    expect(sandbox.message).toMatch(/no monnify-signature header\. Monnify does not sign sandbox webhooks/);
    expect((await verify('github', '', { 'x-hub-signature-256': 'x' })).status).toBe('unavailable');
    expect((await verify('github', 's', { 'x-hub-signature-256': 'x' }, { truncated: true })).message).toMatch(/Only part of this body/);
  });

  it('verifies the raw bytes, not a re-encoding of them', async () => {
    const bytes = Buffer.from([0x7b, 0xff, 0x00, 0x0d, 0x0a, 0x7d]);
    const headers = { 'x-hub-signature-256': 'sha256=' + createHmac('sha256', 's').update(bytes).digest('hex') };
    expect((await verify('github', 's', headers, { bodyBase64: bytes.toString('base64') })).status).toBe('match');
  });

  it('can be inlined into a template literal', () => {
    expect(SIGNATURE_VERIFIER_JS).not.toContain('`');
    expect(SIGNATURE_VERIFIER_JS).not.toContain('${');
  });
});
