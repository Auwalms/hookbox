import { DurableObject } from 'cloudflare:workers';
import { getEndpoint, insertReplay, updateEndpoint } from './db';
import { ENDPOINT_DELETED_CLOSE_CODE, KEEPALIVE_PING, KEEPALIVE_PONG } from './types';
import type { Env } from './env';
import type {
  EventRecord,
  HubClientMessage,
  HubServerMessage,
  RelayClientInfo,
  RelayReplayRequest,
  RelayReplayResponse,
  RelayStatusPayload,
  ReplayRecord,
} from './types';

interface SocketAttachment {
  role: 'ui' | 'relay';
  endpointId: string;
  clientId: string;
  target?: string;
  autoForward?: boolean;
  tunnelUrl?: string | null;
  connectedAt: string;
}

interface PendingReplay {
  resolve: (res: RelayReplayResponse) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

export class EndpointHub extends DurableObject<Env> {
  private pendingReplays = new Map<string, PendingReplay>();

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    // Relays ping every 25s. Answering in the runtime keeps a hibernated hub
    // asleep, so idle relays cost no Durable Object duration (free plan).
    // Auto-response matches the exact string only, so the ping must be constant.
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair(KEEPALIVE_PING, KEEPALIVE_PONG));
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === '/ws') {
      const upgradeHeader = request.headers.get('Upgrade');
      if (upgradeHeader?.toLowerCase() !== 'websocket') {
        return new Response('Expected WebSocket upgrade', { status: 426 });
      }

      const role = url.searchParams.get('role') === 'relay' ? 'relay' : 'ui';
      const endpointId = url.searchParams.get('endpointId') ?? '';
      const clientId = url.searchParams.get('clientId') || crypto.randomUUID().slice(0, 8);
      const target = url.searchParams.get('target') || 'http://localhost:3000';
      const autoForward = url.searchParams.get('autoForward') !== 'false';
      const tunnelUrl = url.searchParams.get('tunnelUrl') || null;

      const pair = new WebSocketPair();
      const [client, server] = Object.values(pair);

      const attachment: SocketAttachment = {
        role,
        endpointId,
        clientId,
        target: role === 'relay' ? target : undefined,
        autoForward: role === 'relay' ? autoForward : undefined,
        tunnelUrl: role === 'relay' ? tunnelUrl : undefined,
        connectedAt: new Date().toISOString(),
      };

      this.ctx.acceptWebSocket(server, [role]);
      server.serializeAttachment(attachment);

      if (role === 'relay') {
        if (tunnelUrl && endpointId) await this.setEndpointTunnel(endpointId, tunnelUrl);
        this.broadcastRelayStatus();
      } else {
        this.sendToSocket(server, {
          type: 'relay:status',
          status: this.getRelayStatus(),
        });
      }

      return new Response(null, { status: 101, webSocket: client });
    }

    // The endpoint was deleted: drop every client with a close code that tells
    // relays and dashboards not to reconnect, and fail in-flight replays.
    if (url.pathname === '/close-all' && request.method === 'POST') {
      for (const ws of this.ctx.getWebSockets()) {
        try {
          ws.close(ENDPOINT_DELETED_CLOSE_CODE, 'Endpoint deleted');
        } catch {
          // Already closing.
        }
      }
      for (const [id, pending] of this.pendingReplays) {
        clearTimeout(pending.timer);
        pending.reject(new Error('Endpoint deleted'));
        this.pendingReplays.delete(id);
      }
      return Response.json({ ok: true });
    }

    if (url.pathname === '/status' && request.method === 'GET') {
      return Response.json(this.getRelayStatus());
    }

    if (url.pathname === '/notify-event' && request.method === 'POST') {
      const { event } = (await request.json()) as { event: EventRecord };
      this.broadcastToRole('ui', { type: 'event:new', event });
      // Only one relay auto-forwards, so a second terminal (or a stale
      // reconnect) never delivers the same webhook to localhost twice.
      // The others still receive the event so they can log it.
      const forwarder = this.getForwardingRelay();
      for (const ws of this.ctx.getWebSockets('relay')) {
        this.sendToSocket(ws, { type: 'event:new', event, forward: ws === forwarder });
      }
      return Response.json({ ok: true });
    }

    if (url.pathname === '/notify-replay' && request.method === 'POST') {
      const { replay } = (await request.json()) as { replay: ReplayRecord };
      this.broadcastToRole('ui', { type: 'replay:result', replay });
      return Response.json({ ok: true });
    }

    if (url.pathname === '/relay-replay' && request.method === 'POST') {
      const payload = (await request.json()) as Omit<RelayReplayRequest, 'type'> & {
        clientId?: string;
      };
      const relays = this.ctx.getWebSockets('relay');
      if (relays.length === 0) {
        return Response.json(
          { error: 'No CLI relay is currently connected for this endpoint.' },
          { status: 503 }
        );
      }

      let targetSocket = relays[0];
      if (payload.clientId) {
        const match = relays.find((ws) => {
          const att = ws.deserializeAttachment() as SocketAttachment | null;
          return att?.clientId === payload.clientId;
        });
        if (match) targetSocket = match;
      }

      const replayRequest: RelayReplayRequest = {
        type: 'replay:request',
        replayId: payload.replayId,
        targetUrl: payload.targetUrl,
        method: payload.method,
        path: payload.path,
        query: payload.query,
        headers: payload.headers,
        bodyBase64: payload.bodyBase64,
      };

      try {
        const response = await this.dispatchReplayToRelay(targetSocket, replayRequest);
        return Response.json(response);
      } catch (err) {
        return Response.json(
          {
            type: 'replay:response',
            replayId: payload.replayId,
            status: null,
            durationMs: 0,
            responseHeaders: {},
            responseBody: '',
            error: err instanceof Error ? err.message : String(err),
          } satisfies RelayReplayResponse,
          { status: 504 }
        );
      }
    }

    return new Response('Not found', { status: 404 });
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    if (typeof message !== 'string') return;
    let parsed: HubClientMessage;
    try {
      parsed = JSON.parse(message) as HubClientMessage;
    } catch {
      return;
    }

    // JSON pings from relays older than the auto-response; these wake the hub.
    if (parsed.type === 'ping') {
      this.sendToSocket(ws, { type: 'pong', ts: parsed.ts });
      return;
    }

    if (parsed.type === 'replay:response') {
      const pending = this.pendingReplays.get(parsed.replayId);
      if (pending) {
        clearTimeout(pending.timer);
        this.pendingReplays.delete(parsed.replayId);
        pending.resolve(parsed);
      }
      return;
    }

    if (parsed.type === 'relay:tunnel_update') {
      const att = ws.deserializeAttachment() as SocketAttachment | null;
      if (att && att.role === 'relay') {
        att.tunnelUrl = parsed.tunnelUrl;
        ws.serializeAttachment(att);
        if (att.endpointId) await this.setEndpointTunnel(att.endpointId, parsed.tunnelUrl);
        this.broadcastRelayStatus();
      }
      return;
    }

    if (parsed.type === 'relay:forward_result') {
      const replay: ReplayRecord = {
        id: crypto.randomUUID(),
        event_id: parsed.eventId,
        target_url: parsed.targetUrl,
        via: 'relay',
        status: parsed.status,
        duration_ms: parsed.durationMs,
        response_headers: JSON.stringify(parsed.responseHeaders ?? {}),
        response_body: parsed.responseBody ?? '',
        error: parsed.error,
        replayed_at: new Date().toISOString(),
      };
      try {
        await insertReplay(this.env.DB, replay);
      } catch {
        // The event was deleted (cleared, expired or its endpoint removed)
        // while the relay was forwarding it: nothing left to record against.
        return;
      }
      this.broadcastToRole('ui', { type: 'replay:result', replay });
    }
  }

  async webSocketClose(ws: WebSocket): Promise<void> {
    await this.onRelayGone(ws);
  }

  async webSocketError(ws: WebSocket): Promise<void> {
    await this.onRelayGone(ws);
  }

  /** Close and error can both fire for one socket; every step here is idempotent. */
  private async onRelayGone(ws: WebSocket): Promise<void> {
    const att = ws.deserializeAttachment() as SocketAttachment | null;
    if (att?.role !== 'relay') return;
    this.broadcastRelayStatus(ws);
    await this.releaseTunnel(att, ws);
  }

  /**
   * A quick tunnel dies with the relay that started it, so stop offering its
   * URL. Only clears the stored URL if it is still this relay's: a URL set by
   * hand in the endpoint settings, or by another relay since, is left alone.
   * If another connected relay has a tunnel, its URL takes over.
   */
  private async releaseTunnel(att: SocketAttachment, closing: WebSocket): Promise<void> {
    if (!att.tunnelUrl || !att.endpointId) return;
    const endpoint = await getEndpoint(this.env.DB, att.endpointId);
    if (!endpoint || endpoint.tunnel_url !== att.tunnelUrl) return;

    let successor: string | null = null;
    for (const ws of this.ctx.getWebSockets('relay')) {
      if (ws === closing) continue;
      const other = ws.deserializeAttachment() as SocketAttachment | null;
      if (other?.tunnelUrl) {
        successor = other.tunnelUrl;
        break;
      }
    }
    await this.setEndpointTunnel(att.endpointId, successor);
  }

  private async setEndpointTunnel(endpointId: string, tunnelUrl: string | null): Promise<void> {
    await updateEndpoint(this.env.DB, endpointId, { tunnel_url: tunnelUrl });
    this.broadcastToRole('ui', { type: 'endpoint:tunnel', tunnelUrl });
  }

  /** The most recently connected relay with auto-forward on, if any. */
  private getForwardingRelay(excluding?: WebSocket): WebSocket | null {
    let best: WebSocket | null = null;
    let bestAt = '';
    for (const ws of this.ctx.getWebSockets('relay')) {
      if (ws === excluding) continue;
      const att = ws.deserializeAttachment() as SocketAttachment | null;
      if (!att || att.autoForward === false) continue;
      if (att.connectedAt >= bestAt) {
        best = ws;
        bestAt = att.connectedAt;
      }
    }
    return best;
  }

  private getRelayStatus(excluding?: WebSocket): RelayStatusPayload {
    const relays: RelayClientInfo[] = [];
    const forwarder = this.getForwardingRelay(excluding);
    for (const ws of this.ctx.getWebSockets('relay')) {
      if (ws === excluding) continue;
      const att = ws.deserializeAttachment() as SocketAttachment | null;
      if (!att) continue;
      relays.push({
        clientId: att.clientId,
        target: att.target ?? 'http://localhost:3000',
        autoForward: att.autoForward ?? true,
        tunnelUrl: att.tunnelUrl ?? null,
        connectedAt: att.connectedAt,
        forwarding: ws === forwarder,
      });
    }
    return {
      connected: relays.length > 0,
      relays,
    };
  }

  private broadcastRelayStatus(excluding?: WebSocket): void {
    this.broadcastToRole('ui', {
      type: 'relay:status',
      status: this.getRelayStatus(excluding),
    });
  }

  private broadcastToRole(role: 'ui' | 'relay', msg: HubServerMessage): void {
    const serialized = JSON.stringify(msg);
    for (const ws of this.ctx.getWebSockets(role)) {
      try {
        ws.send(serialized);
      } catch {
        // Ignore stale sockets
      }
    }
  }

  private sendToSocket(ws: WebSocket, msg: HubServerMessage): void {
    try {
      ws.send(JSON.stringify(msg));
    } catch {
      // Ignore closed socket
    }
  }

  private dispatchReplayToRelay(
    ws: WebSocket,
    req: RelayReplayRequest
  ): Promise<RelayReplayResponse> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingReplays.delete(req.replayId);
        reject(new Error('CLI relay timed out waiting for localhost response (25s)'));
      }, 25_000);

      this.pendingReplays.set(req.replayId, { resolve, reject, timer });
      try {
        ws.send(JSON.stringify(req));
      } catch (err) {
        clearTimeout(timer);
        this.pendingReplays.delete(req.replayId);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }
}
