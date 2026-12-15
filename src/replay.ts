import { base64ToUint8Array } from './db';
import { sanitizeForwardHeaders } from './forwarding';
import type { EventRecord, ReplayRecord } from './types';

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
