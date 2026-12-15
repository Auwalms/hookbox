#!/usr/bin/env node
import { spawn, type ChildProcess } from 'node:child_process';
import { buildTargetUrl, sanitizeForwardHeaders } from '../src/replay';
import { KEEPALIVE_PING } from '../src/types';
import type { EventRecord, HubServerMessage, RelayReplayRequest } from '../src/types';

interface CliConfig {
  url: string;
  slug: string;
  target: string;
  token?: string;
  autoForward: boolean;
  spawnTunnel: boolean;
  tunnelUrl: string | null;
  /** Extra origins (besides --target and the tunnel) that replays may hit. */
  extraAllowedOrigins: string[];
}

function toOrigin(raw: string): string | null {
  try {
    return new URL(raw).origin;
  } catch {
    return null;
  }
}

function printHelp(): void {
  console.log(`
Hookbox Localhost CLI Relay & Browser Tunnel

Usage:
  npm run relay -- --url <hookbox-url> --slug <endpoint-slug> [options]

Options:
  --url <url>          Hookbox Worker base URL (default: HOOKBOX_URL or http://127.0.0.1:8787)
  --slug <slug>        Permanent endpoint slug (required, or HOOKBOX_SLUG)
  --target <url>       Localhost target URL (default: http://localhost:3000)
  --token <token>      Admin token if ADMIN_TOKEN is set. Prefer the HOOKBOX_TOKEN env
                       var: command-line flags are visible to other users via \`ps\`
  --no-forward         Do not auto-forward live events; only handle UI-triggered replays
  --tunnel             Launch a Cloudflare Quick Tunnel (cloudflared) for --target and sync URL to UI
  --tunnel-url <url>   Register an existing public/tunnel URL with the UI
  --allow-origin <o>   Comma-separated extra origins that dashboard replays may target.
                       By default only the --target and tunnel origins are allowed.
  -h, --help           Show this help message
`);
}

function parseArgs(argv: string[]): CliConfig {
  const args = new Map<string, string | boolean>();
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') {
      printHelp();
      process.exit(0);
    }
    if (arg.startsWith('--')) {
      const key = arg.slice(2);
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) {
        args.set(key, true);
      } else {
        args.set(key, next);
        i++;
      }
    }
  }

  const url = String(args.get('url') || process.env.HOOKBOX_URL || 'http://127.0.0.1:8787').replace(/\/$/, '');
  const slug = String(args.get('slug') || process.env.HOOKBOX_SLUG || '').trim();
  const target = String(args.get('target') || process.env.HOOKBOX_TARGET || 'http://localhost:3000').replace(/\/$/, '');
  const token = (args.get('token') as string | undefined) || process.env.HOOKBOX_TOKEN || undefined;
  const autoForward = !args.has('no-forward');
  const spawnTunnel = Boolean(args.get('tunnel'));
  const tunnelUrl = (args.get('tunnel-url') as string | undefined) || null;
  const extraAllowedOrigins: string[] = [];
  for (const raw of String(args.get('allow-origin') || '').split(',')) {
    if (!raw.trim()) continue;
    const origin = toOrigin(raw.trim());
    if (!origin) {
      console.error(`Error: --allow-origin value is not a valid URL: ${raw.trim()}`);
      process.exit(1);
    }
    extraAllowedOrigins.push(origin);
  }

  if (!slug) {
    console.error('Error: --slug is required (or set HOOKBOX_SLUG).');
    printHelp();
    process.exit(1);
  }
  if (!toOrigin(target)) {
    console.error(`Error: --target is not a valid URL: ${target}`);
    process.exit(1);
  }

  return { url, slug, target, token, autoForward, spawnTunnel, tunnelUrl, extraAllowedOrigins };
}

async function forwardHttp(params: {
  targetUrl: string;
  method: string;
  headers: Record<string, string>;
  bodyBase64: string;
}): Promise<{
  status: number | null;
  durationMs: number;
  responseHeaders: Record<string, string>;
  responseBody: string;
  error: string | null;
}> {
  const method = params.method.toUpperCase();
  const headers = sanitizeForwardHeaders(params.headers);
  const canHaveBody = method !== 'GET' && method !== 'HEAD';
  const body =
    canHaveBody && params.bodyBase64 ? Buffer.from(params.bodyBase64, 'base64') : undefined;

  const startedAt = Date.now();
  try {
    const res = await fetch(params.targetUrl, {
      method,
      headers,
      body,
      redirect: 'manual',
    });
    const durationMs = Date.now() - startedAt;
    const responseBody = (await res.text()).slice(0, 100_000);
    const responseHeaders: Record<string, string> = {};
    res.headers.forEach((v, k) => {
      responseHeaders[k] = v;
    });
    return {
      status: res.status,
      durationMs,
      responseHeaders,
      responseBody,
      error: null,
    };
  } catch (err) {
    return {
      status: null,
      durationMs: Date.now() - startedAt,
      responseHeaders: {},
      responseBody: '',
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

function startQuickTunnel(
  target: string,
  onUrl: (tunnelUrl: string) => void
): ChildProcess | null {
  console.log(`[tunnel] Starting cloudflared quick tunnel for ${target}...`);
  const proc = spawn('cloudflared', ['tunnel', '--url', target, '--no-autoupdate'], {
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  const urlRegex = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/i;
  let found = false;

  const inspectChunk = (chunk: Buffer) => {
    const text = chunk.toString('utf8');
    if (!found) {
      const match = text.match(urlRegex);
      if (match) {
        found = true;
        console.log(`[tunnel] Browser tunnel ready: ${match[0]}`);
        onUrl(match[0]);
      }
    }
  };

  proc.stdout?.on('data', inspectChunk);
  proc.stderr?.on('data', inspectChunk);

  proc.on('error', (err: NodeJS.ErrnoException) => {
    if (err.code === 'ENOENT') {
      console.warn(
        '[tunnel] cloudflared binary not found. Install it with: brew install cloudflared\n' +
          '[tunnel] Continuing with WebSocket localhost relay only.'
      );
    } else {
      console.warn(`[tunnel] Failed to start cloudflared: ${err.message}`);
    }
  });

  proc.on('exit', (code) => {
    if (code !== null && code !== 0) {
      console.warn(`[tunnel] cloudflared exited with code ${code}`);
    }
  });

  return proc;
}

async function main(): Promise<void> {
  const config = parseArgs(process.argv.slice(2));
  const clientId = `cli-${Math.random().toString(36).slice(2, 8)}`;
  let currentTunnelUrl: string | null = config.tunnelUrl;
  let activeWs: WebSocket | null = null;
  let tunnelProc: ChildProcess | null = null;
  let shuttingDown = false;
  let reconnectDelayMs = 1000;

  if (config.spawnTunnel) {
    tunnelProc = startQuickTunnel(config.target, (url) => {
      currentTunnelUrl = url;
      if (activeWs && activeWs.readyState === WebSocket.OPEN) {
        activeWs.send(JSON.stringify({ type: 'relay:tunnel_update', tunnelUrl: url }));
      }
    });
  }

  const shutdown = () => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log('\n[relay] Shutting down...');
    if (activeWs) activeWs.close();
    if (tunnelProc && !tunnelProc.killed) {
      tunnelProc.kill('SIGTERM');
    }
    process.exit(0);
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  // A failed WebSocket upgrade only surfaces as close code 1006, so a wrong
  // token or slug would otherwise retry forever, silently using up Worker
  // requests (100k/day on the free plan). Check over HTTP once and exit.
  try {
    const res = await fetch(`${config.url}/api/endpoints/${encodeURIComponent(config.slug)}`, {
      headers: config.token ? { Authorization: `Bearer ${config.token}` } : {},
    });
    if (res.status === 401) {
      console.error('[relay] Unauthorized: set HOOKBOX_TOKEN (or --token) to the ADMIN_TOKEN.');
      process.exit(1);
    }
    if (res.status === 404) {
      console.error(`[relay] Endpoint "${config.slug}" does not exist. Create it in the dashboard first.`);
      process.exit(1);
    }
    if (res.status === 503) {
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      console.error(`[relay] Server refused: ${body.error ?? 'HTTP 503'}`);
      process.exit(1);
    }
  } catch {
    // Server unreachable: fall through and let the reconnect loop retry.
  }

  const connect = () => {
    if (shuttingDown) return;

    const wsUrl = new URL(config.url);
    wsUrl.protocol = wsUrl.protocol === 'https:' ? 'wss:' : 'ws:';
    wsUrl.pathname = `/ws/${encodeURIComponent(config.slug)}`;
    wsUrl.searchParams.set('role', 'relay');
    wsUrl.searchParams.set('clientId', clientId);
    wsUrl.searchParams.set('target', config.target);
    wsUrl.searchParams.set('autoForward', String(config.autoForward));
    if (currentTunnelUrl) {
      wsUrl.searchParams.set('tunnelUrl', currentTunnelUrl);
    }
    // Send the token as a header, not in the URL, so it never shows up in
    // access logs. Node's built-in WebSocket (undici) accepts `headers`,
    // which browsers do not; the dashboard uses its session cookie instead.
    const ws = config.token
      ? new WebSocket(wsUrl.toString(), {
          headers: { Authorization: `Bearer ${config.token}` },
        } as unknown as string[])
      : new WebSocket(wsUrl.toString());
    activeWs = ws;
    let pingTimer: ReturnType<typeof setInterval> | null = null;

    ws.addEventListener('open', () => {
      reconnectDelayMs = 1000;
      console.log(
        `[relay] Connected to ${config.url}/h/${config.slug} -> ${config.target} (auto-forward: ${
          config.autoForward ? 'ON' : 'OFF'
        })`
      );
      if (currentTunnelUrl) {
        ws.send(JSON.stringify({ type: 'relay:tunnel_update', tunnelUrl: currentTunnelUrl }));
      }
      pingTimer = setInterval(() => {
        if (ws.readyState === WebSocket.OPEN) {
          // Constant string: the hub answers it in the runtime without waking up.
          ws.send(KEEPALIVE_PING);
        }
      }, 25_000);
    });

    ws.addEventListener('message', async (evt) => {
      if (typeof evt.data !== 'string') return;
      let msg: HubServerMessage;
      try {
        msg = JSON.parse(evt.data) as HubServerMessage;
      } catch {
        return;
      }

      if (msg.type === 'event:new') {
        // Older hubs omit `forward`; treat that as "forward".
        await handleIncomingEvent(ws, msg.event, config, msg.forward !== false);
      } else if (msg.type === 'replay:request') {
        const allowed = new Set([
          toOrigin(config.target)!,
          ...(currentTunnelUrl ? [toOrigin(currentTunnelUrl)] : []),
          ...config.extraAllowedOrigins,
        ]);
        await handleReplayRequest(ws, msg, allowed);
      }
    });

    ws.addEventListener('close', (evt) => {
      if (pingTimer) clearInterval(pingTimer);
      if (shuttingDown) return;
      console.warn(
        `[relay] Disconnected (code ${evt.code}). Reconnecting in ${Math.round(
          reconnectDelayMs / 1000
        )}s...`
      );
      setTimeout(connect, reconnectDelayMs);
      reconnectDelayMs = Math.min(reconnectDelayMs * 2, 10_000);
    });

    ws.addEventListener('error', () => {
      // Close event handles reconnect
    });
  };

  connect();
}

async function handleIncomingEvent(
  ws: WebSocket,
  event: EventRecord,
  config: CliConfig,
  selectedToForward: boolean
): Promise<void> {
  if (!config.autoForward) {
    console.log(`[event] Captured ${event.method} ${event.path} (${event.body_size} B)`);
    return;
  }
  if (!selectedToForward) {
    console.log(
      `[event] Captured ${event.method} ${event.path} (${event.body_size} B), ` +
        'not forwarded: another relay connected more recently and is forwarding'
    );
    return;
  }

  const targetUrl = buildTargetUrl(config.target, event.path, event.query, true);

  if (event.body_truncated) {
    const error =
      `Body (${event.body_size} B) exceeded MAX_BODY_BYTES and was stored truncated; ` +
      'not forwarded. Replay it from the dashboard with an edited payload.';
    console.warn(`[forward] ${event.method} ${targetUrl} -> SKIPPED: ${error}`);
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(
        JSON.stringify({
          type: 'relay:forward_result',
          eventId: event.id,
          targetUrl,
          status: null,
          durationMs: 0,
          responseHeaders: {},
          responseBody: '',
          error,
        })
      );
    }
    return;
  }
  const headers = JSON.parse(event.headers || '{}') as Record<string, string>;
  const result = await forwardHttp({
    targetUrl,
    method: event.method,
    headers,
    bodyBase64: event.body_base64,
  });

  if (result.error) {
    console.error(`[forward] ${event.method} ${targetUrl} -> ERROR: ${result.error}`);
  } else {
    console.log(
      `[forward] ${event.method} ${targetUrl} -> HTTP ${result.status} (${result.durationMs}ms)`
    );
  }

  if (ws.readyState === WebSocket.OPEN) {
    ws.send(
      JSON.stringify({
        type: 'relay:forward_result',
        eventId: event.id,
        targetUrl,
        ...result,
      })
    );
  }
}

async function handleReplayRequest(
  ws: WebSocket,
  req: RelayReplayRequest,
  allowedOrigins: Set<string | null>
): Promise<void> {
  // The relay runs inside your network. Without this check, anyone holding
  // the dashboard token could make it send requests to any host on your LAN.
  const origin = toOrigin(req.targetUrl);
  if (!origin || !allowedOrigins.has(origin)) {
    const error =
      `Refused: ${origin ?? req.targetUrl} is not an allowed replay target for this relay. ` +
      `Allowed: ${[...allowedOrigins].filter(Boolean).join(', ')}. ` +
      'Restart the relay with --allow-origin to permit it.';
    console.warn(`[replay] ${req.method} ${req.targetUrl} -> ${error}`);
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(
        JSON.stringify({
          type: 'replay:response',
          replayId: req.replayId,
          status: null,
          durationMs: 0,
          responseHeaders: {},
          responseBody: '',
          error,
        })
      );
    }
    return;
  }

  const result = await forwardHttp({
    targetUrl: req.targetUrl,
    method: req.method,
    headers: req.headers,
    bodyBase64: req.bodyBase64,
  });

  if (result.error) {
    console.error(`[replay] ${req.method} ${req.targetUrl} -> ERROR: ${result.error}`);
  } else {
    console.log(
      `[replay] ${req.method} ${req.targetUrl} -> HTTP ${result.status} (${result.durationMs}ms)`
    );
  }

  if (ws.readyState === WebSocket.OPEN) {
    ws.send(
      JSON.stringify({
        type: 'replay:response',
        replayId: req.replayId,
        ...result,
      })
    );
  }
}

main().catch((err) => {
  console.error('[relay] Fatal error:', err);
  process.exit(1);
});
