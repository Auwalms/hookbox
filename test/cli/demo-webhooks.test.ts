import { createPublicKey, verify } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { buildRequest, DEMO_SECRETS, discordKeys, parseOptions, PROVIDERS, rng } from '../../scripts/demo-webhooks';
import { SIGNATURE_VERIFIER_JS } from '../../src/signatures';

const verifier = new Function(`${SIGNATURE_VERIFIER_JS}; return HookboxSignatures;`)() as {
  detectProvider(headers: Record<string, string>): string;
  verifySignature(opts: Record<string, unknown>): Promise<{ status: string; staleForReplay?: boolean }>;
};

const NOW_SEC = 1797336000;
const discord = discordKeys();
const all = (provider: (typeof PROVIDERS)[number]) =>
  Array.from({ length: 10 }, (_, i) => buildRequest(provider, i, NOW_SEC, 42, discord));

describe('demo webhooks', () => {
  it.each(['github', 'slack', 'stripe'] as const)('%s: every request is detected and its signature matches in the dashboard', async (provider) => {
    for (const req of all(provider)) {
      expect(verifier.detectProvider(req.headers)).toBe(provider);
      const result = await verifier.verifySignature({
        provider,
        secret: DEMO_SECRETS[provider],
        headers: req.headers,
        bodyBase64: Buffer.from(req.body).toString('base64'),
        now: NOW_SEC * 1000,
      });
      expect(result.status, `${provider} ${req.event}`).toBe('match');
    }
  });

  it('discord: Ed25519 over timestamp + body verifies with the printed public key', () => {
    const publicKey = createPublicKey({
      key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), Buffer.from(discord.publicKeyHex, 'hex')]),
      format: 'der',
      type: 'spki',
    });
    for (const req of all('discord')) {
      const signed = Buffer.from(req.headers['x-signature-timestamp'] + req.body);
      expect(verify(null, signed, publicKey, Buffer.from(req.headers['x-signature-ed25519'], 'hex'))).toBe(true);
    }
  });

  it('bodies follow each provider\'s envelope and vary by event', () => {
    const gh = all('github');
    expect(new Set(gh.map((r) => r.event))).toEqual(new Set(['push', 'issues', 'pull_request', 'star']));
    for (const r of gh) {
      expect(r.headers['x-github-event']).toBe(r.event);
      expect(JSON.parse(r.body)).toHaveProperty('repository.full_name');
    }
    for (const r of all('slack')) {
      const b = JSON.parse(r.body);
      expect(b.type).toBe('event_callback');
      expect(b.event_id).toMatch(/^Ev/);
      expect(b.event.type).toBe(r.event);
    }
    for (const r of all('discord')) {
      const b = JSON.parse(r.body);
      expect(b).toMatchObject({ version: 1, type: 1, application_id: discord.applicationId });
      expect(b.event.type).toBe(r.event);
    }
    for (const r of all('stripe')) {
      const b = JSON.parse(r.body);
      expect(b.id).toMatch(/^evt_/);
      expect(b).toMatchObject({ object: 'event', type: r.event, livemode: false });
    }
  });

  it('is deterministic for a seed', () => {
    const a = buildRequest('stripe', 3, NOW_SEC, 7, discord);
    const b = buildRequest('stripe', 3, NOW_SEC, 7, discord);
    expect(JSON.parse(a.body).data).toEqual(JSON.parse(b.body).data);
    expect(rng(1)()).toBe(rng(1)());
  });
});

describe('parseOptions', () => {
  it('reads slugs and defaults', () => {
    expect(parseOptions(['--github', 'abc', '--stripe', 'def'])).toEqual({
      url: 'http://127.0.0.1:8787',
      count: 10,
      delayMs: 150,
      slugs: { github: 'abc', stripe: 'def' },
    });
    expect(parseOptions(['--slack', 's', '--url', 'https://x.dev/', '--count', '3', '--delay', '0'])).toMatchObject({
      url: 'https://x.dev',
      count: 3,
      delayMs: 0,
    });
  });

  it('rejects a missing slug and bad numbers', () => {
    expect(() => parseOptions([])).toThrow(/at least one/);
    expect(() => parseOptions(['--github', 'a', '--count', '0'])).toThrow(/--count/);
    expect(() => parseOptions(['--github', 'a', '--delay', 'x'])).toThrow(/--delay/);
  });
});
