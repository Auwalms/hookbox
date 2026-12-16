import { createExecutionContext, env, waitOnExecutionContext } from 'cloudflare:test';
import { expect } from 'vitest';
import worker from '../src/index';
import type { Env } from '../src/env';

export const BASE = 'https://hookbox.test';
export const TOKEN = 'test-token-0123456789-abcdefghij';
export const AUTH = { Authorization: `Bearer ${TOKEN}` };

/** Call the Worker in-process, as Cloudflare would, and wait for waitUntil work. */
export async function call(
  path: string,
  init: RequestInit = {},
  envOverride: Partial<Env> = {},
  base = BASE
): Promise<Response> {
  const ctx = createExecutionContext();
  const res = await worker.fetch(new Request(base + path, init), { ...env, ...envOverride }, ctx);
  await waitOnExecutionContext(ctx);
  return res;
}

/** Authenticated JSON API call. */
export async function api<T = any>(
  path: string,
  init: Omit<RequestInit, 'body'> & { body?: unknown } = {}
): Promise<{ status: number; json: T }> {
  const res = await call(path, {
    ...init,
    headers: { 'content-type': 'application/json', ...AUTH, ...(init.headers ?? {}) },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
  return { status: res.status, json: (await res.json()) as T };
}

/** Each test gets its own endpoint, so tests never see each other's events. */
export async function createEndpoint(body: Record<string, unknown> = {}): Promise<string> {
  const slug = `t-${crypto.randomUUID().slice(0, 12)}`;
  const { status } = await api('/api/endpoints', { method: 'POST', body: { id: slug, ...body } });
  expect(status).toBe(201);
  return slug;
}

export async function listEvents(slug: string): Promise<any[]> {
  const { json } = await api(`/api/endpoints/${slug}/events`);
  return json.events;
}

/** All Set-Cookie headers (a plain get() would join them with commas). */
export function setCookies(res: Response): string[] {
  return res.headers.getSetCookie();
}

export function base64ToBytes(b64: string): Uint8Array {
  return Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Poll until `check` returns a truthy value, or fail after `timeoutMs`. */
export async function eventually<T>(check: () => Promise<T>, timeoutMs = 2000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  let last: T = await check();
  while (!last && Date.now() < deadline) {
    await sleep(20);
    last = await check();
  }
  if (!last) throw new Error(`Condition not met within ${timeoutMs}ms`);
  return last;
}

/** A WebSocket client connected through the Worker, with a message inbox. */
export interface TestSocket {
  ws: WebSocket;
  /** Resolve with the first unconsumed message matching `match`, or fail after `timeoutMs`. */
  next<T = any>(match: (msg: any) => boolean, timeoutMs?: number): Promise<T>;
  /** Raw (non-JSON) frames, e.g. the keep-alive "pong". */
  raw: string[];
  /** Resolves with the close code when the server closes the socket. */
  closed: Promise<number>;
}

export async function connectSocket(
  slug: string,
  params: Record<string, string> = {}
): Promise<TestSocket> {
  const qs = new URLSearchParams(params).toString();
  const res = await call(`/ws/${slug}?${qs}`, { headers: { ...AUTH, Upgrade: 'websocket' } });
  expect(res.status).toBe(101);
  const ws = res.webSocket!;
  ws.accept();

  const inbox: any[] = [];
  const raw: string[] = [];
  ws.addEventListener('message', (evt) => {
    const data = evt.data as string;
    try {
      inbox.push(JSON.parse(data));
    } catch {
      raw.push(data);
    }
  });

  const closed = new Promise<number>((resolve) => ws.addEventListener('close', (evt) => resolve(evt.code)));

  return {
    ws,
    raw,
    closed,
    async next(match, timeoutMs = 2000) {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        const i = inbox.findIndex(match);
        if (i >= 0) return inbox.splice(i, 1)[0];
        await sleep(10);
      }
      throw new Error(`No matching message within ${timeoutMs}ms. Inbox: ${JSON.stringify(inbox).slice(0, 500)}`);
    },
  };
}
