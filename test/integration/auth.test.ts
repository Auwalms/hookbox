import { describe, expect, it } from 'vitest';
import { AUTH, TOKEN, call, setCookies } from '../helpers';

async function login(): Promise<string> {
  const res = await call('/api/auth/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ token: TOKEN }),
  });
  expect(res.status).toBe(200);
  const setCookie = setCookies(res).find((c) => c.startsWith('hookbox_session='));
  expect(setCookie).toBeDefined();
  return setCookie!.split(';')[0].slice('hookbox_session='.length);
}

const withCookie = (cookie: string) => ({ headers: { Cookie: cookie } });

describe('token mode (ADMIN_TOKEN set)', () => {
  it('rejects API calls without credentials', async () => {
    expect((await call('/api/endpoints')).status).toBe(401);
  });

  it('accepts a Bearer token', async () => {
    expect((await call('/api/endpoints', { headers: AUTH })).status).toBe(200);
  });

  it('rejects a wrong Bearer token', async () => {
    const res = await call('/api/endpoints', { headers: { Authorization: 'Bearer nope' } });
    expect(res.status).toBe(401);
  });

  it('no longer accepts the token in the query string', async () => {
    expect((await call(`/api/endpoints?token=${TOKEN}`)).status).toBe(401);
  });

  it('refuses login with the wrong token', async () => {
    const res = await call('/api/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ token: 'nope' }),
    });
    expect(res.status).toBe(401);
  });
});

describe('session cookie', () => {
  it('is signed and expiring, and never contains the admin token', async () => {
    const session = await login();
    expect(session).not.toContain(TOKEN);
    const [exp] = session.split('.');
    const ttl = Number(exp) - Date.now() / 1000;
    expect(ttl).toBeGreaterThan(29 * 24 * 3600);
    expect(ttl).toBeLessThanOrEqual(30 * 24 * 3600);
  });

  it('authenticates API calls and reports authenticated status', async () => {
    const session = await login();
    expect((await call('/api/endpoints', withCookie(`hookbox_session=${session}`))).status).toBe(200);
    const status = await call('/api/auth/status', withCookie(`hookbox_session=${session}`));
    expect(await status.json()).toEqual({ authRequired: true, authenticated: true, misconfigured: false });
  });

  it('rejects a tampered signature', async () => {
    const session = await login();
    const tampered = session.slice(0, -1) + (session.endsWith('A') ? 'B' : 'A');
    expect((await call('/api/endpoints', withCookie(`hookbox_session=${tampered}`))).status).toBe(401);
  });

  it('rejects a signature replayed onto a different expiry', async () => {
    const session = await login();
    const sig = session.split('.')[1];
    const forged = `${Math.floor(Date.now() / 1000) + 10 * 365 * 24 * 3600}.${sig}`;
    expect((await call('/api/endpoints', withCookie(`hookbox_session=${forged}`))).status).toBe(401);
  });

  it('rejects a session signed with a different ADMIN_TOKEN (token rotation)', async () => {
    const session = await login();
    const res = await call('/api/endpoints', withCookie(`hookbox_session=${session}`), {
      ADMIN_TOKEN: 'rotated-token-0123456789-abcdefghij',
    });
    expect(res.status).toBe(401);
  });

  it('ignores the legacy raw-token cookie', async () => {
    expect((await call('/api/endpoints', withCookie(`hookbox_token=${TOKEN}`))).status).toBe(401);
  });

  it('logout clears both the session and the legacy cookie', async () => {
    const res = await call('/api/auth/logout', { method: 'POST' });
    const cleared = setCookies(res).map((c) => c.split('=')[0]);
    expect(cleared).toEqual(expect.arrayContaining(['hookbox_session', 'hookbox_token']));
  });
});

describe('fail closed without ADMIN_TOKEN', () => {
  const noToken = { ADMIN_TOKEN: undefined };

  it('refuses the API, WebSocket and login on a public host with 503', async () => {
    expect((await call('/api/endpoints', {}, noToken)).status).toBe(503);
    expect((await call('/ws/anything', { headers: { Upgrade: 'websocket' } }, noToken)).status).toBe(503);
    const loginRes = await call(
      '/api/auth/login',
      { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' },
      noToken
    );
    expect(loginRes.status).toBe(503);
  });

  it('tells the dashboard it is misconfigured', async () => {
    const res = await call('/api/auth/status', {}, noToken);
    const body = (await res.json()) as { misconfigured: boolean; error: string };
    expect(body.misconfigured).toBe(true);
    expect(body.error).toContain('wrangler secret put ADMIN_TOKEN');
  });

  it('stays open on localhost for local development', async () => {
    const res = await call('/api/endpoints', {}, noToken, 'http://localhost:8787');
    expect(res.status).toBe(200);
  });

  it('still accepts webhooks on public ingest URLs', async () => {
    // Unknown slug: 404 from ingest, not 503 from the auth guard.
    expect((await call('/h/does-not-exist', { method: 'POST' }, noToken)).status).toBe(404);
  });
});

// A deploy flow such as the Deploy to Cloudflare button may pre-fill the
// example token from .dev.vars.example; such an instance must not be usable
// by anyone who has read this repo.
describe('fail closed with a weak ADMIN_TOKEN on a public host', () => {
  const login = (token: string) =>
    call(
      '/api/auth/login',
      { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token }) },
      { ADMIN_TOKEN: token }
    );

  it.each([
    ['the old example placeholder', 'dev-secret-change-me', 'still a placeholder'],
    ['a placeholder in any case', 'CHANGE-ME', 'still a placeholder'],
    ['a short token', 'hunter2-hunter2', 'shorter than 24 characters'],
  ])('refuses %s, even when the request presents it', async (_label, token, reason) => {
    const bearer = { headers: { Authorization: `Bearer ${token}` } };
    expect((await call('/api/endpoints', bearer, { ADMIN_TOKEN: token })).status).toBe(503);
    expect((await call('/ws/anything', { headers: { Upgrade: 'websocket', ...bearer.headers } }, { ADMIN_TOKEN: token })).status).toBe(503);
    expect((await login(token)).status).toBe(503);

    const status = (await (await call('/api/auth/status', {}, { ADMIN_TOKEN: token })).json()) as { misconfigured: boolean; error: string };
    expect(status.misconfigured).toBe(true);
    expect(status.error).toContain(reason);
    expect(status.error).toContain('openssl rand -base64 32');
  });

  it('accepts a 24-character token', async () => {
    const token = 'abcdefghijklmnopqrstuvwx';
    expect((await call('/api/endpoints', { headers: { Authorization: `Bearer ${token}` } }, { ADMIN_TOKEN: token })).status).toBe(200);
  });

  it('allows a short token on localhost, for local development', async () => {
    const res = await call('/api/endpoints', { headers: { Authorization: 'Bearer dev' } }, { ADMIN_TOKEN: 'dev' }, 'http://localhost:8787');
    expect(res.status).toBe(200);
    // ...and still requires it there.
    expect((await call('/api/endpoints', {}, { ADMIN_TOKEN: 'dev' }, 'http://localhost:8787')).status).toBe(401);
  });
});
