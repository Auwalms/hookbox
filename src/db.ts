import type { EndpointRecord, EndpointSummary, EventRecord, ReplayRecord } from './types';

export function arrayBufferToBase64(input: ArrayBuffer | Uint8Array): string {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary);
}

export function base64ToUint8Array(base64: string): Uint8Array {
  if (!base64) return new Uint8Array(0);
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export function decodeTextPreview(buffer: ArrayBuffer, maxChars = 64_000): string | null {
  if (buffer.byteLength === 0) return '';
  try {
    const decoder = new TextDecoder('utf-8', { fatal: false, ignoreBOM: false });
    const text = decoder.decode(buffer);
    return text.length > maxChars ? text.slice(0, maxChars) : text;
  } catch {
    return null;
  }
}

export function sanitizeSlug(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-_]/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 64);
}

export function generateSlug(): string {
  const alphabet = 'abcdefghijklmnopqrstuvwxyz0123456789';
  const bytes = new Uint8Array(10);
  crypto.getRandomValues(bytes);
  let out = '';
  for (const b of bytes) {
    out += alphabet[b % alphabet.length];
  }
  return out;
}

export async function listEndpoints(db: D1Database): Promise<EndpointSummary[]> {
  const { results } = await db
    .prepare(
      `SELECT
        ep.*,
        COUNT(ev.id) AS event_count,
        MAX(ev.received_at) AS last_event_at
       FROM endpoints ep
       LEFT JOIN events ev ON ev.endpoint_id = ep.id
       GROUP BY ep.id
       ORDER BY ep.created_at DESC`
    )
    .all<EndpointSummary>();
  return results;
}

export async function getEndpoint(db: D1Database, id: string): Promise<EndpointRecord | null> {
  return db.prepare('SELECT * FROM endpoints WHERE id = ?').bind(id).first<EndpointRecord>();
}

export async function createEndpoint(
  db: D1Database,
  input: {
    id?: string;
    name?: string;
    response_status?: number;
    response_headers?: Record<string, string>;
    response_body?: string;
    response_delay_ms?: number;
    tunnel_url?: string | null;
  }
): Promise<EndpointRecord> {
  const id = input.id ? sanitizeSlug(input.id) : generateSlug();
  if (!id) {
    throw new Error('Invalid endpoint slug');
  }
  const record: EndpointRecord = {
    id,
    name: (input.name ?? id).trim() || id,
    response_status: clampInt(input.response_status ?? 200, 100, 599),
    response_headers: JSON.stringify(
      input.response_headers ?? { 'content-type': 'application/json' }
    ),
    response_body: input.response_body ?? '{"ok":true}',
    response_delay_ms: clampInt(input.response_delay_ms ?? 0, 0, 10000),
    tunnel_url: input.tunnel_url?.trim() || null,
    created_at: new Date().toISOString(),
  };

  await db
    .prepare(
      `INSERT INTO endpoints
        (id, name, response_status, response_headers, response_body, response_delay_ms, tunnel_url, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .bind(
      record.id,
      record.name,
      record.response_status,
      record.response_headers,
      record.response_body,
      record.response_delay_ms,
      record.tunnel_url,
      record.created_at
    )
    .run();

  return record;
}

export async function updateEndpoint(
  db: D1Database,
  id: string,
  patch: {
    name?: string;
    response_status?: number;
    response_headers?: Record<string, string>;
    response_body?: string;
    response_delay_ms?: number;
    tunnel_url?: string | null;
  }
): Promise<EndpointRecord | null> {
  const existing = await getEndpoint(db, id);
  if (!existing) return null;

  const updated: EndpointRecord = {
    ...existing,
    name: patch.name !== undefined ? patch.name.trim() || existing.id : existing.name,
    response_status:
      patch.response_status !== undefined
        ? clampInt(patch.response_status, 100, 599)
        : existing.response_status,
    response_headers:
      patch.response_headers !== undefined
        ? JSON.stringify(patch.response_headers)
        : existing.response_headers,
    response_body:
      patch.response_body !== undefined ? patch.response_body : existing.response_body,
    response_delay_ms:
      patch.response_delay_ms !== undefined
        ? clampInt(patch.response_delay_ms, 0, 10000)
        : existing.response_delay_ms,
    tunnel_url:
      patch.tunnel_url !== undefined ? patch.tunnel_url?.trim() || null : existing.tunnel_url,
  };

  await db
    .prepare(
      `UPDATE endpoints
       SET name = ?, response_status = ?, response_headers = ?, response_body = ?, response_delay_ms = ?, tunnel_url = ?
       WHERE id = ?`
    )
    .bind(
      updated.name,
      updated.response_status,
      updated.response_headers,
      updated.response_body,
      updated.response_delay_ms,
      updated.tunnel_url,
      id
    )
    .run();

  return updated;
}

export async function deleteEndpoint(db: D1Database, id: string): Promise<boolean> {
  const res = await db.prepare('DELETE FROM endpoints WHERE id = ?').bind(id).run();
  return (res.meta?.changes ?? 0) > 0;
}

export async function insertEvent(
  db: D1Database,
  event: EventRecord,
  maxEventsPerEndpoint = 500
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO events
        (id, endpoint_id, method, path, query, headers, body_base64, body_text, body_size, body_truncated, content_type, source_ip, received_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .bind(
      event.id,
      event.endpoint_id,
      event.method,
      event.path,
      event.query,
      event.headers,
      event.body_base64,
      event.body_text,
      event.body_size,
      event.body_truncated,
      event.content_type,
      event.source_ip,
      event.received_at
    )
    .run();

  if (maxEventsPerEndpoint > 0) {
    await db
      .prepare(
        `DELETE FROM events
         WHERE endpoint_id = ?
           AND id NOT IN (
             SELECT id FROM events
             WHERE endpoint_id = ?
             ORDER BY received_at DESC
             LIMIT ?
           )`
      )
      .bind(event.endpoint_id, event.endpoint_id, maxEventsPerEndpoint)
      .run();
  }
}

export async function listEvents(
  db: D1Database,
  endpointId: string,
  options: { limit?: number; method?: string; search?: string } = {}
): Promise<EventRecord[]> {
  const limit = clampInt(options.limit ?? 100, 1, 500);
  const clauses: string[] = ['endpoint_id = ?'];
  const bindings: unknown[] = [endpointId];

  if (options.method) {
    clauses.push('method = ?');
    bindings.push(options.method.toUpperCase());
  }
  if (options.search) {
    clauses.push('(path LIKE ? OR query LIKE ? OR headers LIKE ? OR body_text LIKE ?)');
    const pattern = `%${options.search}%`;
    bindings.push(pattern, pattern, pattern, pattern);
  }

  bindings.push(limit);

  const { results } = await db
    .prepare(
      `SELECT * FROM events
       WHERE ${clauses.join(' AND ')}
       ORDER BY received_at DESC
       LIMIT ?`
    )
    .bind(...bindings)
    .all<EventRecord>();

  return results;
}

export async function getEvent(db: D1Database, id: string): Promise<EventRecord | null> {
  return db.prepare('SELECT * FROM events WHERE id = ?').bind(id).first<EventRecord>();
}

export async function deleteEvent(db: D1Database, id: string): Promise<boolean> {
  const res = await db.prepare('DELETE FROM events WHERE id = ?').bind(id).run();
  return (res.meta?.changes ?? 0) > 0;
}

export async function clearEndpointEvents(db: D1Database, endpointId: string): Promise<number> {
  const res = await db
    .prepare('DELETE FROM events WHERE endpoint_id = ?')
    .bind(endpointId)
    .run();
  return res.meta?.changes ?? 0;
}

/** Deletes events received before `cutoffIso` (their replays cascade). Returns rows deleted. */
export async function deleteEventsReceivedBefore(db: D1Database, cutoffIso: string): Promise<number> {
  const res = await db.prepare('DELETE FROM events WHERE received_at < ?').bind(cutoffIso).run();
  return res.meta?.changes ?? 0;
}

/**
 * Current database size in bytes. D1 reports it in every query's metadata
 * (`size_after`), so this costs one trivial read and no extra table.
 */
export async function getDatabaseSizeBytes(db: D1Database): Promise<number | null> {
  const res = await db.prepare('SELECT 1').run();
  const size = (res.meta as { size_after?: number } | undefined)?.size_after;
  return typeof size === 'number' ? size : null;
}

export async function insertReplay(db: D1Database, replay: ReplayRecord): Promise<void> {
  await db
    .prepare(
      `INSERT INTO replays
        (id, event_id, target_url, via, status, duration_ms, response_headers, response_body, error, replayed_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .bind(
      replay.id,
      replay.event_id,
      replay.target_url,
      replay.via,
      replay.status,
      replay.duration_ms,
      replay.response_headers,
      replay.response_body,
      replay.error,
      replay.replayed_at
    )
    .run();
}

export async function listReplays(db: D1Database, eventId: string): Promise<ReplayRecord[]> {
  const { results } = await db
    .prepare('SELECT * FROM replays WHERE event_id = ? ORDER BY replayed_at DESC LIMIT 50')
    .bind(eventId)
    .all<ReplayRecord>();
  return results;
}

function clampInt(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, Math.round(value)));
}
