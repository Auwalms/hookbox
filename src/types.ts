// Shared by the Worker and the Node CLI: no Workers-only types in here.
/**
 * Keep-alive frames. Plain constant strings (not JSON) so the hub's
 * WebSocket auto-response can answer them without waking the Durable Object.
 */
export const KEEPALIVE_PING = 'ping';
export const KEEPALIVE_PONG = 'pong';

/**
 * WebSocket close code the hub uses when its endpoint is deleted. Clients
 * must not reconnect after it (a relay exits; the dashboard stops retrying).
 */
export const ENDPOINT_DELETED_CLOSE_CODE = 4404;

export interface EndpointRecord {
  id: string;
  name: string;
  response_status: number;
  response_headers: string; // JSON string
  response_body: string;
  response_delay_ms: number;
  tunnel_url: string | null;
  created_at: string;
}

export interface EndpointSummary extends EndpointRecord {
  event_count: number;
  last_event_at: string | null;
}

export interface EventRecord {
  id: string;
  endpoint_id: string;
  method: string;
  path: string;
  query: string;
  headers: string; // JSON string of Record<string, string>
  body_base64: string;
  body_text: string | null;
  body_size: number; // original size in bytes, even when truncated
  body_truncated: number; // 1 when only the first MAX_BODY_BYTES were stored
  content_type: string | null;
  source_ip: string | null;
  received_at: string;
}

export interface ReplayRecord {
  id: string;
  event_id: string;
  target_url: string;
  via: 'server' | 'relay';
  status: number | null;
  duration_ms: number | null;
  response_headers: string | null;
  response_body: string | null;
  error: string | null;
  replayed_at: string;
}

export interface RelayClientInfo {
  clientId: string;
  target: string;
  autoForward: boolean;
  tunnelUrl: string | null;
  connectedAt: string;
  forwarding: boolean; // true for the single relay that auto-forwards live events
}

export interface RelayStatusPayload {
  connected: boolean;
  relays: RelayClientInfo[];
}

export interface RelayReplayRequest {
  type: 'replay:request';
  replayId: string;
  targetUrl: string;
  method: string;
  path: string;
  query: string;
  headers: Record<string, string>;
  bodyBase64: string;
}

export interface RelayReplayResponse {
  type: 'replay:response';
  replayId: string;
  status: number | null;
  durationMs: number;
  responseHeaders: Record<string, string>;
  responseBody: string;
  error: string | null;
}

export type HubServerMessage =
  | { type: 'event:new'; event: EventRecord; forward?: boolean }
  | { type: 'replay:result'; replay: ReplayRecord }
  | { type: 'relay:status'; status: RelayStatusPayload }
  /** The endpoint's stored tunnel URL changed (a relay registered or released one). */
  | { type: 'endpoint:tunnel'; tunnelUrl: string | null }
  | RelayReplayRequest
  | { type: 'pong'; ts: number };

export type HubClientMessage =
  | RelayReplayResponse
  | { type: 'relay:tunnel_update'; tunnelUrl: string | null }
  | { type: 'relay:forward_result'; eventId: string; targetUrl: string; status: number | null; durationMs: number; responseHeaders: Record<string, string>; responseBody: string; error: string | null }
  | { type: 'ping'; ts: number };
