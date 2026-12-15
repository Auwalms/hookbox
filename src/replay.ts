import { base64ToUint8Array } from './db';
import type { EventRecord, ReplayRecord } from './types';

const STRIPPED_HEADERS = new Set([
  'host',
  'content-length',
  'connection',
  'keep-alive',
  'transfer-encoding',
  'upgrade',
  'accept-encoding',
  'cf-connecting-ip',
  'cf-ipcountry',
  'cf-ray',
  'cf-visitor',
  'cf-worker',
  'x-forwarded-for',
  'x-forwarded-proto',
  'x-real-ip',
]);

export function sanitizeForwardHeaders(
  headers: Record<string, string>
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(headers)) {
    const lower = key.toLowerCase();
    if (STRIPPED_HEADERS.has(lower)) continue;
    out[key] = value;
  }
  return out;
}

export function buildTargetUrl(
  baseTarget: string,
  subpath: string,
  query: string,
  appendSubpath = true
): string {
  const url = new URL(baseTarget);
  if (appendSubpath && subpath && subpath !== '/') {
    const basePath = url.pathname.replace(/\/$/, '');
    const extraPath = subpath.startsWith('/') ? subpath : `/${subpath}`;
    url.pathname = `${basePath}${extraPath}`;
  }
  if (query) {
    const cleanQuery = query.startsWith('?') ? query.slice(1) : query;
    if (cleanQuery) {
      url.search = url.search ? `${url.search}&${cleanQuery}` : `?${cleanQuery}`;
    }
  }
  return url.toString();
}

export async function executeServerReplay(params: {
  event: EventRecord;
  targetUrl: string;
  methodOverride?: string;
  headersOverride?: Record<string, string>;
  bodyBase64Override?: string;
}): Promise<ReplayRecord> {
  const method = (params.methodOverride || params.event.method).toUpperCase();
  const rawHeaders =
    params.headersOverride ?? (JSON.parse(params.event.headers) as Record<string, string>);
  const headers = sanitizeForwardHeaders(rawHeaders);
  const bodyBase64 =
    params.bodyBase64Override !== undefined
      ? params.bodyBase64Override
      : params.event.body_base64;

  const canHaveBody = method !== 'GET' && method !== 'HEAD';
  const bodyBytes = canHaveBody && bodyBase64 ? base64ToUint8Array(bodyBase64) : undefined;

  const startedAt = Date.now();
  try {
    const res = await fetch(params.targetUrl, {
      method,
      headers,
      body: bodyBytes,
      redirect: 'manual',
    });
    const durationMs = Date.now() - startedAt;
    const responseText = (await res.text()).slice(0, 100_000);
    const responseHeaders: Record<string, string> = {};
    res.headers.forEach((value, key) => {
      responseHeaders[key] = value;
    });

    return {
      id: crypto.randomUUID(),
      event_id: params.event.id,
      target_url: params.targetUrl,
      via: 'server',
      status: res.status,
      duration_ms: durationMs,
      response_headers: JSON.stringify(responseHeaders),
      response_body: responseText,
      error: null,
      replayed_at: new Date().toISOString(),
    };
  } catch (err) {
    return {
      id: crypto.randomUUID(),
      event_id: params.event.id,
      target_url: params.targetUrl,
      via: 'server',
      status: null,
      duration_ms: Date.now() - startedAt,
      response_headers: null,
      response_body: null,
      error: err instanceof Error ? err.message : String(err),
      replayed_at: new Date().toISOString(),
    };
  }
}
